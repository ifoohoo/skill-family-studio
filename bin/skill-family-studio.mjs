#!/usr/bin/env node
// @requirement REQ-STUDIO-017
// @feature STU003
// @feature STU004
// @feature STU006
// @feature STU010
// @feature STU020
// @scenario S-025

import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { resolveContained, writeFileAtomic } from 'skill-family-harness-node';
import {
  inspectAppInstallStatus,
  installDesktopApp,
  launchStandaloneAppWindow,
  resolveDefaultStudioPaths,
  uninstallDesktopApp,
} from '../src/app-installer.mjs';
import { DEFAULT_LOCK_WARN_MS } from '../src/runtime-bridge.mjs';
import {
  HANDOFF_OPEN_MODES,
  collectHandoffBundle,
  ensureAntigravitySidecarConfig,
  normalizeHandoffHostId,
  startSidecarProxyServer,
  writeLatestHandoffPointer,
} from '../src/handoff-collector.mjs';
import {
  STUDIO_SESSION_ENV_KEY,
  buildStudioChildEnv,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../src/runtime-store.mjs';
import { collectStudioSnapshot, createStudioServer, normalizeStudioTab, runStudioDoctor } from '../src/server.mjs';
import { computePathDigest, initWorkspaceConfig, inspectSetup } from '../src/setup-advisor.mjs';
import { runCheckGates } from '../src/guard/check-gates.mjs';
import { runGuardCommand } from '../src/guard/guard-cli.mjs';
import { runTxnCliCommand } from '../src/execution-txn-manager/txn-cli.mjs';

export const DEFAULT_STUDIO_PORT = 57630;
const CLI_PATH = fileURLToPath(import.meta.url);
const INHERITED_STUDIO_SESSION_ENV = process.env[STUDIO_SESSION_ENV_KEY];

function buildGuardEnv() {
  return {
    ...process.env,
    ...(INHERITED_STUDIO_SESSION_ENV !== undefined
      ? { [STUDIO_SESSION_ENV_KEY]: INHERITED_STUDIO_SESSION_ENV }
      : { [STUDIO_SESSION_ENV_KEY]: undefined }),
  };
}

function printHelp() {
  process.stdout.write(`skill-family-studio —— 制品图谱审阅与 Foundation 运行态监控统一控制台

用法：
  skill-family-studio [subcommand] [options]

可用子命令（省略子命令时默认执行 serve）：
  inspect-setup  只读探测当前目录角色（单仓 / 高阶仓 / 详设子仓 / 多仓父目录）与推荐启动方式
  init-workspace 安全生成声明式 .studio-workspace.json 多仓边界配置
  serve          在前台启动单端口本地回环控制台（默认 127.0.0.1:57630）
  ensure         幂等检测目标端口是否已收录当前目录并复用；未收录则隔离拉起新端口
  open           ensure 的兼容别名，供制品助手等委托调用幂等打开控制台
  app            零参数读取上次工作区或 ~/SkillStudio/Projects，启动服务并以独立窗口打开
  install-app    跨平台一键安装桌面应用入口并初始化默认托管工作区
  status-app     只读检查桌面应用安装状态与 Node.js 运行时寻址
  uninstall-app  安全移除 Studio 桌面入口（绝不删除 ~/SkillStudio/Projects 项目文件）
  snapshot            离线采集设计态制品图、审阅汇总与运行态 JSON 快照
  doctor              核验本地 Node.js 版本、离线宽屏前端资产与生态仓库扫描状态
  check-gates         只读执行仓内治理门禁检查（Schema 2.0；退出码 0/2，UNMANAGED_EDITS 独立退出码 20）
  guard <install|status|uninstall> 管理或查看本地治理门禁守卫（安装须在人类原生终端显式确认）
  txn <list|rollback> 人类原生终端受控事务排查与严格 CAS 前像回滚（免签急救锁）
  handoff             只读采集跨宿主上下文并装配四卡核对台（支持 sidebar / browser 双模式）
  serve-sidecar-proxy 启动 Sidecar 本地回环代理并转发至当前活动 Studio 端口

常用参数：
  --root <dir>            工作区根目录（默认当前目录）
  --port <port>           监听端口（serve/ensure/open 默认 57630，传 0 使用随机空闲端口）
  --scan-roots <dirs>     逗号分隔的生态扫描目录（传 none 仅扫描 --root）
  --tab <tab>             默认打开页签：workbench（引导向导）| guide（兼容 overview）| lifecycle | graph | review | runtime（兼容 monitor）
  --repo <id>             默认选中的仓库标识
  --from-host <host>      handoff 来源宿主：auto|antigravity|claude-code|codex|workbuddy|qoder|kimi-code（兼容 claude/kimi）
  --open <mode>           handoff 打开方式：sidebar | browser（默认 browser）
  --session-id <id>       指定需要接力的外部宿主会话 ID
  --workbuddy-db <path>   指定 WorkBuddy SQLite 数据库路径（默认按主目录标准路径只读探测）
  --no-browser            handoff browser 模式下仅输出 URL 与 JSON，不自动调用系统浏览器
  --target-port <port>    serve-sidecar-proxy 指定转发目标 Studio 端口
  --target-dir <dir>      install-app / status-app / uninstall-app 指定应用安装目录
  --desktop-shortcut      install-app 额外创建桌面快捷入口
  --no-native-compile     install-app 在 macOS 上跳过 swiftc 原生窗口编译，仅生成脚本壳
  --app-launch            ensure 默认回落至上次工作区或 ~/SkillStudio/Projects
  --mode <mode>           init-workspace 模式：single | related | custom
  --guard                 init-workspace 同步安装治理门禁守卫（与 guard install 同等失败关闭）
  --base <ref>            check-gates 指定的 Git 对比基线引用
  --run-id <runId>        check-gates 指定唯一主运行记录（未命中不回落）
  --confirm-human-terminal guard install 显式确认当前处于人类原生终端
  --title <text>          init-workspace 工作区标题
  --role <role>           init-workspace 角色（portfolio | workspace）
  --reviews-file <path>   审阅台账保存路径（默认仓外 ~/.skill-family-studio/runtime/<digest>/reviews.json）
  --registry <path>       运行态监控注册表路径（兼容 Foundation check monitor 委托）
  --home-dir <dir>        覆盖仓外运行态与偏好目录根（用于沙箱隔离测试）
  --runtime-dir <dir>     显式指定仓外运行态写目录根（映射为 runtimeBaseDir，与宿主会话目录解耦）
  --host-home-dir <dir>   显式指定只读扫描多宿主会话的主目录根（默认读取系统 HOME）
  --lock-warn-ms <ms>     令牌锁持锁超时预警阈值毫秒数（默认 30000）
  --allowed-root <dir>    额外允许运行态监控读取的根目录（可重复传入）
  --workbench-url <url>   兼容传入的外部工作台关联地址
  --writable              显式开启审阅落盘模式（默认可写）
  --readonly              只读预览模式，拒绝审阅批注或结论落盘
  --out <relPath>         snapshot 子命令将 JSON 写入 --root 内的相对路径
  --json                  显式声明结构化 JSON 输出（各子命令默认输出 JSON，保留兼容调用）
  --version, -v           显示当前版本号
  --help, -h              显示本帮助说明
`);
}

function probeStudioJson(port, reqPath, timeoutMs = 1200) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(null);
  return new Promise(resolveProbe => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: reqPath, method: 'GET', timeout: timeoutMs },
      res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolveProbe(res.statusCode === 200 ? data : null);
          } catch {
            resolveProbe(null);
          }
        });
      },
    );
    req.on('error', () => resolveProbe(null));
    req.on('timeout', () => { req.destroy(); resolveProbe(null); });
    req.end();
  });
}

async function probeStudioHealth(port, timeoutMs = 1200) {
  const data = await probeStudioJson(port, '/api/health', timeoutMs);
  return data?.ok === true && data?.service === 'skill-family-studio' ? data : null;
}

export function parseStudioCliArgs(argv = []) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      port: { type: 'string' },
      'scan-roots': { type: 'string' },
      tab: { type: 'string' },
      repo: { type: 'string' },
      'reviews-file': { type: 'string' },
      registry: { type: 'string' },
      'home-dir': { type: 'string' },
      'runtime-dir': { type: 'string' },
      'host-home-dir': { type: 'string' },
      'lock-warn-ms': { type: 'string' },
      'allowed-root': { type: 'string', multiple: true },
      'workbench-url': { type: 'string' },
      'target-dir': { type: 'string' },
      'desktop-shortcut': { type: 'boolean', default: false },
      'no-native-compile': { type: 'boolean', default: false },
      'app-launch': { type: 'boolean', default: false },
      mode: { type: 'string' },
      base: { type: 'string' },
      'run-id': { type: 'string' },
      guard: { type: 'boolean', default: false },
      'confirm-human-terminal': { type: 'boolean', default: false },
      title: { type: 'string' },
      role: { type: 'string' },
      'from-host': { type: 'string' },
      open: { type: 'string' },
      'session-id': { type: 'string' },
      'workbuddy-db': { type: 'string' },
      'no-browser': { type: 'boolean', default: false },
      'target-port': { type: 'string' },
      out: { type: 'string' },
      writable: { type: 'boolean' },
      readonly: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.writable === true && values.readonly === true) {
    throw new Error('--writable 与 --readonly 互斥，不能同时传入。');
  }
  const subcommand = positionals[0] || (values.help ? 'help' : (values.version ? 'version' : 'serve'));
  const effectiveWritable = values.readonly ? false : (values.writable !== undefined ? Boolean(values.writable) : true);
  const rawTab = values.tab || (values.registry ? 'runtime' : null);
  const normalizedTab = normalizeStudioTab(rawTab);
  const defaultPortForCmd = subcommand === 'serve-sidecar-proxy'
    ? (Number.parseInt(process.env.PORT || '0', 10) || 0)
    : DEFAULT_STUDIO_PORT;
  const port = values.port !== undefined ? Number.parseInt(values.port, 10) : defaultPortForCmd;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`无效的 --port 参数 "${values.port}"；须为 0 至 65535 之间的整数。`);
  }
  const targetPort = values['target-port'] !== undefined ? Number.parseInt(values['target-port'], 10) : null;
  if (targetPort !== null && (!Number.isInteger(targetPort) || targetPort <= 0 || targetPort > 65535)) {
    throw new Error(`无效的 --target-port 参数 "${values['target-port']}"；须为 1 至 65535 之间的整数。`);
  }
  const fromHost = values['from-host'] !== undefined
    ? normalizeHandoffHostId(values['from-host'], { allowAuto: true })
    : 'auto';
  const openMode = values.open !== undefined ? String(values.open).trim().toLowerCase() : 'browser';
  if (!HANDOFF_OPEN_MODES.includes(openMode)) {
    throw new Error(`无效的 --open 参数 "${values.open}"；允许值：sidebar | browser。`);
  }
  const lockWarnMs = values['lock-warn-ms'] !== undefined
    ? Number.parseInt(values['lock-warn-ms'], 10)
    : DEFAULT_LOCK_WARN_MS;
  const allowedRoots = (values['allowed-root'] ?? [])
    .flatMap(item => String(item).split(','))
    .map(s => s.trim())
    .filter(Boolean);

  return {
    subcommand,
    subAction: positionals[1] || null,
    help: Boolean(values.help),
    version: Boolean(values.version),
    json: Boolean(values.json),
    explicitRoot: values.root !== undefined,
    root: resolve(values.root || '.'),
    port,
    targetPort,
    fromHost,
    openMode,
    sessionId: values['session-id'] || null,
    workbuddyDbPath: values['workbuddy-db'] || null,
    noBrowser: Boolean(values['no-browser']),
    scanRoots: values['scan-roots'],
    tab: normalizedTab,
    repo: values.repo || null,
    reviewsPath: values['reviews-file'] || null,
    runtimeRegistryPath: values.registry || null,
    homeDir: values['home-dir'] || undefined,
    runtimeBaseDir: values['runtime-dir'] ? resolve(values['runtime-dir']) : null,
    hostHomeDir: values['host-home-dir'] ? resolve(values['host-home-dir']) : null,
    lockWarnMs: Number.isFinite(lockWarnMs) && lockWarnMs > 0 ? lockWarnMs : DEFAULT_LOCK_WARN_MS,
    allowedRoots,
    workbenchUrl: values['workbench-url'] || null,
    targetDir: values['target-dir'] || null,
    desktopShortcut: Boolean(values['desktop-shortcut']),
    noNativeCompile: Boolean(values['no-native-compile']),
    appLaunch: Boolean(values['app-launch']),
    writable: effectiveWritable,
    out: values.out || null,
    mode: values.mode || 'single',
    baseRef: values.base || null,
    runId: values['run-id'] || null,
    guard: Boolean(values.guard),
    confirmHumanTerminal: Boolean(values['confirm-human-terminal']),
    title: values.title || null,
    role: values.role || null,
  };
}

export async function ensureStudioDaemon({
  root = '.',
  port = DEFAULT_STUDIO_PORT,
  scanRoots,
  tab,
  repo,
  writable = true,
  reviewsPath = null,
  runtimeRegistryPath = null,
  homeDir = undefined,
  runtimeBaseDir = null,
  hostHomeDir = null,
  lockWarnMs = DEFAULT_LOCK_WARN_MS,
  allowedRoots = [],
  workbenchUrl = null,
} = {}) {
  const resolvedRoot = resolve(root);
  const rootReal = await realpath(resolvedRoot).catch(() => resolvedRoot);
  const targetDigest = computePathDigest(rootReal);
  const normalizedTab = normalizeStudioTab(tab);
  const buildUrl = (p, repoOverride = repo) => {
    const query = new URLSearchParams();
    if (normalizedTab) query.set('tab', normalizedTab);
    if (repoOverride) query.set('repo', repoOverride);
    const suffix = query.toString() ? `?${query}` : '';
    return `http://127.0.0.1:${p}/${suffix}`;
  };

  let spawnPort = port;
  let isolatedFromPort = null;
  if (port > 0) {
    const existing = await probeStudioHealth(port);
    if (existing) {
      const stateDoc = await probeStudioJson(port, '/api/studio/state', 1500);
      const reposList = stateDoc?.ecosystem?.repos || [];
      const matchedRepo = reposList.find(r => r?.pathDigest && r.pathDigest === targetDigest) || null;
      const rootMatched = existing.rootDigest === targetDigest || stateDoc?.rootDigest === targetDigest;
      if (matchedRepo || rootMatched) {
        const effectiveRepo = repo || matchedRepo?.id || null;
        return {
          ok: true,
          reused: true,
          port,
          pid: existing.pid ?? null,
          matchedRepoId: matchedRepo?.id ?? null,
          url: buildUrl(port, effectiveRepo),
          health: existing,
        };
      }
      // 现有实例未收录目标 --root，改为独立分配空闲端口，避免打开错误的仓库工作区
      spawnPort = 0;
      isolatedFromPort = port;
    }
  }

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: resolvedRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const studioLogPath = join(layout.logsDir, 'studio.log');
  const logFd = await open(studioLogPath, 'a');
  const readyDir = await mkdtemp(join(await realpath(tmpdir()), 'sfs-ensure-ready-'));
  const readyFile = join(readyDir, 'ready.json');

  const childArgs = [
    CLI_PATH, 'serve',
    '--root', resolvedRoot,
    '--port', String(spawnPort),
    '--lock-warn-ms', String(lockWarnMs),
    ...(writable ? ['--writable'] : ['--readonly']),
  ];
  if (reviewsPath) childArgs.push('--reviews-file', reviewsPath);
  if (runtimeRegistryPath) childArgs.push('--registry', runtimeRegistryPath);
  if (homeDir) childArgs.push('--home-dir', String(homeDir));
  if (runtimeBaseDir) childArgs.push('--runtime-dir', String(runtimeBaseDir));
  if (hostHomeDir) childArgs.push('--host-home-dir', String(hostHomeDir));
  if (scanRoots) childArgs.push('--scan-roots', String(scanRoots));
  if (normalizedTab) childArgs.push('--tab', normalizedTab);
  if (repo) childArgs.push('--repo', String(repo));
  if (workbenchUrl) childArgs.push('--workbench-url', String(workbenchUrl));
  for (const ar of allowedRoots) childArgs.push('--allowed-root', String(ar));

  try {
    const hasProxyEnv = Boolean(process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY);
    const child = spawn(process.execPath, childArgs, {
      cwd: resolvedRoot,
      detached: true,
      stdio: ['ignore', logFd.fd, logFd.fd],
      env: buildStudioChildEnv(process.env, {
        ...(hasProxyEnv && !process.env.NODE_USE_ENV_PROXY ? { NODE_USE_ENV_PROXY: '1' } : {}),
        SF_MONITOR_READY_FILE: readyFile,
      }),
    });
    child.unref();
    await logFd.close();

    const deadline = Date.now() + 6000;
    let actualPort = spawnPort > 0 ? spawnPort : null;
    while (Date.now() < deadline) {
      if (!actualPort) {
        try {
          const rj = JSON.parse(await readFile(readyFile, 'utf8'));
          if (Number.isInteger(rj?.port) && rj.port > 0) actualPort = rj.port;
        } catch {}
      }
      if (actualPort) {
        const ready = await probeStudioHealth(actualPort, 800);
        if (ready) {
          const finalUrl = buildUrl(actualPort);
          await writeAtomicWithFsync(
            layout.daemonIndexFile,
            `${JSON.stringify({
              pid: child.pid,
              port: actualPort,
              rootDigest: layout.rootDigest,
              url: finalUrl,
              startedAt: new Date().toISOString(),
            }, null, 2)}\n`,
            { baseDir: layout.daemonIndexBoundary || layout.safeBaseBoundary },
          );
          return {
            ok: true,
            reused: false,
            pid: child.pid,
            port: actualPort,
            url: finalUrl,
            ...(isolatedFromPort ? {
              isolatedFromPort,
              note: `端口 ${isolatedFromPort} 运行中的工作台未收录目标仓库，已为你独立启动新端口 ${actualPort}，避免打开错误项目。`,
            } : {}),
          };
        }
      }
      await new Promise(r => setTimeout(r, 90));
    }
    throw new Error(`后台启动 skill-family-studio 超时（端口 ${spawnPort} 未在 6 秒内就绪）；请检查 ${studioLogPath}。`);
  } finally {
    await rm(readyDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function resolveAppLaunchRoot({ explicitRoot, root }) {
  if (explicitRoot) return resolve(root);
  const { prefsFile, defaultProjectsRoot } = resolveDefaultStudioPaths();
  await mkdir(defaultProjectsRoot, { recursive: true });
  try {
    if (existsSync(prefsFile)) {
      const pSt = await lstat(prefsFile);
      if (!pSt.isSymbolicLink() && pSt.isFile()) {
        const parsed = JSON.parse(await readFile(prefsFile, 'utf8'));
        const cand = typeof parsed?.lastWorkspaceRoot === 'string' ? parsed.lastWorkspaceRoot.trim() : '';
        if (cand) {
          const cSt = await lstat(cand).catch(() => null);
          if (cSt && !cSt.isSymbolicLink() && cSt.isDirectory()) {
            return resolve(cand);
          }
        }
      }
    }
  } catch {}
  return defaultProjectsRoot;
}

async function main(argv = process.argv.slice(2)) {
  if (argv[0] === 'txn') {
    await runTxnCliCommand(argv.slice(1), { env: process.env });
    return;
  }
  const opts = parseStudioCliArgs(argv);
  if (opts.help || opts.subcommand === 'help') {
    printHelp();
    return;
  }
  if (opts.version || opts.subcommand === 'version') {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`${pkg.version}\n`);
    return;
  }

  if (opts.subcommand === 'install-app') {
    const res = await installDesktopApp({
      targetDir: opts.targetDir,
      desktopShortcut: opts.desktopShortcut,
      compileMacNativeShell: !opts.noNativeCompile,
    });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'status-app') {
    const res = await inspectAppInstallStatus({ targetDir: opts.targetDir });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'uninstall-app') {
    const res = await uninstallDesktopApp({ targetDir: opts.targetDir });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'app') {
    const effectiveRoot = await resolveAppLaunchRoot({ explicitRoot: opts.explicitRoot, root: opts.root });
    const effectiveScanRoots = !opts.explicitRoot && !opts.scanRoots ? 'none' : opts.scanRoots;
    const ensured = await ensureStudioDaemon({ ...opts, root: effectiveRoot, scanRoots: effectiveScanRoots });
    const windowRes = await launchStandaloneAppWindow({ url: ensured.url });
    process.stdout.write(`${JSON.stringify({ ...ensured, window: windowRes }, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'serve') {
    const hasEnvScanRoots = Boolean(
      (process.env.STUDIO_SCAN_ROOTS && process.env.STUDIO_SCAN_ROOTS.trim())
      || (process.env.WORKBENCH_SCAN_ROOTS && process.env.WORKBENCH_SCAN_ROOTS.trim()),
    );
    const hasWorkspaceCfg = existsSync(join(opts.root, '.studio-workspace.json'));
    const effectiveServeScanRoots = opts.scanRoots !== undefined
      ? opts.scanRoots
      : (opts.explicitRoot && !hasEnvScanRoots && !hasWorkspaceCfg ? 'none' : undefined);
    const cliEntryAbs = fileURLToPath(import.meta.url);
    const onRequestRestart = Number.isInteger(opts.port) && opts.port > 0
      ? async ({ port: boundPort, root: boundRoot, writable: boundWritable }) => {
        const nextArgs = [
          cliEntryAbs,
          'serve',
          '--root', boundRoot || opts.root,
          '--port', String(boundPort || opts.port),
          boundWritable ? '--writable' : '--readonly',
        ];
        if (effectiveServeScanRoots !== undefined) nextArgs.push('--scan-roots', String(effectiveServeScanRoots));
        if (opts.reviewsPath) nextArgs.push('--reviews-file', String(opts.reviewsPath));
        if (opts.homeDir) nextArgs.push('--home-dir', String(opts.homeDir));
        if (opts.runtimeBaseDir) nextArgs.push('--runtime-dir', String(opts.runtimeBaseDir));
        if (opts.hostHomeDir) nextArgs.push('--host-home-dir', String(opts.hostHomeDir));
        for (const ar of opts.allowedRoots || []) nextArgs.push('--allowed-root', String(ar));
        let stdio = 'ignore';
        let logHandle = null;
        try {
          const layout = await resolveStudioRuntimeLayout({
            workspaceRoot: boundRoot || opts.root,
            homeDir: opts.homeDir,
            runtimeBaseDir: opts.runtimeBaseDir,
          });
          await ensureStudioRuntimeDirs(layout);
          logHandle = await open(join(layout.logsDir, 'studio.log'), 'a');
          stdio = ['ignore', logHandle.fd, logHandle.fd];
        } catch {}
        const child = spawn(process.execPath, nextArgs, {
          detached: true,
          stdio,
          env: buildStudioChildEnv(process.env),
        });
        child.unref();
        await logHandle?.close().catch(() => {});
        process.exit(0);
      }
      : null;
    const srv = await createStudioServer({
      root: opts.root,
      port: opts.port,
      writable: opts.writable,
      readonlyLocked: Boolean(!opts.writable),
      reviewsPath: opts.reviewsPath,
      runtimeRegistryPath: opts.runtimeRegistryPath,
      homeDir: opts.homeDir,
      runtimeBaseDir: opts.runtimeBaseDir,
      hostHomeDir: opts.hostHomeDir,
      lockWarnMs: opts.lockWarnMs,
      allowedRoots: opts.allowedRoots,
      workbenchUrl: opts.workbenchUrl,
      scanRoots: effectiveServeScanRoots,
      defaultTab: opts.tab,
      defaultRepo: opts.repo,
      onRequestRestart,
    });
    process.stdout.write(`${JSON.stringify({ ok: true, mode: 'serve', port: srv.port, pid: process.pid, url: srv.url, writable: srv.writable })}\n`);
    const shutdown = () => srv.close().then(() => process.exit(0));
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  if (opts.subcommand === 'ensure' || opts.subcommand === 'open') {
    const effectiveRoot = opts.appLaunch && !opts.explicitRoot
      ? await resolveAppLaunchRoot({ explicitRoot: false, root: opts.root })
      : opts.root;
    const hasEnvScanRoots = Boolean(
      (process.env.STUDIO_SCAN_ROOTS && process.env.STUDIO_SCAN_ROOTS.trim())
      || (process.env.WORKBENCH_SCAN_ROOTS && process.env.WORKBENCH_SCAN_ROOTS.trim()),
    );
    const hasWorkspaceCfg = existsSync(join(effectiveRoot, '.studio-workspace.json'));
    const effectiveScanRoots = opts.scanRoots !== undefined
      ? opts.scanRoots
      : ((opts.appLaunch && !opts.explicitRoot) || (opts.explicitRoot && !hasEnvScanRoots && !hasWorkspaceCfg)
        ? 'none'
        : undefined);
    const res = await ensureStudioDaemon({ ...opts, root: effectiveRoot, scanRoots: effectiveScanRoots });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'snapshot') {
    const snap = await collectStudioSnapshot({
      root: opts.root,
      scanRoots: opts.scanRoots,
      repo: opts.repo,
      reviewsPath: opts.reviewsPath,
      runtimeRegistryPath: opts.runtimeRegistryPath,
      homeDir: opts.homeDir,
      runtimeBaseDir: opts.runtimeBaseDir,
      hostHomeDir: opts.hostHomeDir,
    });
    const text = `${JSON.stringify(snap, null, 2)}\n`;
    if (opts.out) {
      const absOut = await resolveContained(opts.root, opts.out);
      await mkdir(dirname(absOut), { recursive: true });
      await writeFileAtomic(opts.root, opts.out, text);
    }
    process.stdout.write(text);
    return;
  }

  if (opts.subcommand === 'inspect-setup') {
    const setup = await inspectSetup({ root: opts.root });
    process.stdout.write(`${JSON.stringify(setup, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'init-workspace') {
    const created = await initWorkspaceConfig({
      root: opts.root,
      mode: opts.mode,
      scanRoots: opts.scanRoots,
      title: opts.title,
      role: opts.role,
    });
    if (opts.guard) {
      const guardResult = await runGuardCommand({
        action: 'install',
        root: opts.root,
        homeDir: opts.homeDir,
        env: buildGuardEnv(),
        confirmHumanTerminal: opts.confirmHumanTerminal,
      });
      const payload = { ...created, ok: Boolean(created?.ok && guardResult?.ok), guardResult };
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      process.exitCode = typeof guardResult?.exitCode === 'number'
        ? guardResult.exitCode
        : (guardResult?.ok ? 0 : 1);
      return;
    }
    process.stdout.write(`${JSON.stringify(created, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'check-gates') {
    const out = await runCheckGates({
      root: opts.root,
      repo: opts.repo,
      baseRef: opts.baseRef,
      scanRoots: opts.scanRoots || 'none',
      homeDir: opts.homeDir,
      runtimeBaseDir: opts.runtimeBaseDir,
      runId: opts.runId || null,
    });
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    process.exitCode = out.exitCode;
    return;
  }

  if (opts.subcommand === 'guard') {
    const out = await runGuardCommand({
      action: opts.subAction || 'status',
      root: opts.root,
      homeDir: opts.homeDir,
      env: buildGuardEnv(),
      confirmHumanTerminal: opts.confirmHumanTerminal,
    });
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    process.exitCode = out.exitCode;
    return;
  }

  if (opts.subcommand === 'doctor') {
    const report = await runStudioDoctor({
      root: opts.root,
      scanRoots: opts.scanRoots,
      homeDir: opts.homeDir,
      env: process.env,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.ok) process.exitCode = 1;
    return;
  }

  if (opts.subcommand === 'handoff') {
    const collected = await collectHandoffBundle({
      workspaceRoot: opts.root,
      fromHost: opts.fromHost,
      openMode: opts.openMode,
      sessionId: opts.sessionId,
      homeDir: opts.homeDir,
      runtimeBaseDir: opts.runtimeBaseDir,
      workbuddyDbPath: opts.workbuddyDbPath,
    });
    const ensured = await ensureStudioDaemon({
      ...opts,
      root: collected.layout.rootReal,
    });
    await writeLatestHandoffPointer({
      homeDir: opts.homeDir,
      handoffId: collected.bundle.handoffId,
      rootDigest: collected.bundle.rootDigest,
      port: ensured.port,
    });

    const handoffParam = encodeURIComponent(collected.bundle.handoffId);
    const browserUrl = `http://127.0.0.1:${ensured.port}/?handoff=${handoffParam}`;
    const embedUrl = `http://127.0.0.1:${ensured.port}/?embed=1&handoff=${handoffParam}`;
    const sidecarUrl = `sidecar://skill-family-studio-pane/?embed=1&handoff=${handoffParam}`;
    const capsuleMarkdown = `[打开 Studio 伴随工作台](${sidecarUrl})`;

    const sidecarResult = opts.openMode === 'sidebar'
      ? await ensureAntigravitySidecarConfig({
          homeDir: opts.homeDir,
          sourceHost: collected.bundle.sourceHost,
          openMode: 'sidebar',
          cliPath: CLI_PATH,
        })
      : { written: false, reason: 'open_mode_not_sidebar', sidecarConfigPath: null };

    if (
      opts.openMode === 'browser' &&
      !opts.noBrowser &&
      !opts.json &&
      process.env.STUDIO_NO_BROWSER !== '1'
    ) {
      try {
        const opener = process.platform === 'darwin'
          ? { cmd: 'open', args: [browserUrl] }
          : process.platform === 'win32'
            ? { cmd: 'cmd', args: ['/c', 'start', '', browserUrl] }
            : { cmd: 'xdg-open', args: [browserUrl] };
        const child = spawn(opener.cmd, opener.args, { detached: true, stdio: 'ignore' });
        child.on('error', () => {});
        child.unref();
      } catch {}
    }

    process.stdout.write(`${JSON.stringify({
      ok: true,
      handoffId: collected.bundle.handoffId,
      rootDigest: collected.bundle.rootDigest,
      sourceHost: collected.bundle.sourceHost,
      handoffStatus: collected.bundle.handoffStatus,
      openMode: opts.openMode,
      port: ensured.port,
      pid: ensured.pid,
      reused: ensured.reused,
      url: opts.openMode === 'sidebar' ? embedUrl : browserUrl,
      browserUrl,
      embedUrl,
      sidecarUrl,
      capsuleMarkdown,
      sidecarWritten: Boolean(sidecarResult.written),
      sidecarConfigPath: sidecarResult.sidecarConfigPath,
      bundleFilePath: collected.bundleFilePath,
      handoffBundle: collected.bundle,
    }, null, 2)}\n`);
    return;
  }

  if (opts.subcommand === 'serve-sidecar-proxy') {
    const proxySrv = await startSidecarProxyServer({
      port: opts.port,
      targetPort: opts.targetPort,
      homeDir: opts.homeDir,
    });
    process.stdout.write(`${JSON.stringify({
      ok: true,
      mode: 'serve-sidecar-proxy',
      port: proxySrv.port,
      targetPort: proxySrv.targetPort,
      url: proxySrv.url,
    })}\n`);
    const shutdown = () => proxySrv.close().then(() => process.exit(0));
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  throw new Error(`未知子命令 "${opts.subcommand}"；请运行 skill-family-studio --help 查看支持的命令（inspect-setup / init-workspace / serve / ensure / open / app / install-app / status-app / uninstall-app / snapshot / doctor / check-gates / guard / handoff / serve-sidecar-proxy）。`);
}

function resolveEntryRealPath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

if (process.argv[1] && resolveEntryRealPath(process.argv[1]) === resolveEntryRealPath(CLI_PATH)) {
  process.env[STUDIO_SESSION_ENV_KEY] = '1';
  main().catch(err => {
    process.stderr.write(`[skill-family-studio] ${err?.message || err}\n`);
    process.exitCode = 1;
  });
}
