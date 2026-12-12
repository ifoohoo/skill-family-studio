// @requirement REQ-STUDIO-022
// @feature STU024
// @scenario S-029
// blindwalk-run / web-capture / L-C 适配器解析与受控 CLI 子进程调用

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildStudioChildEnv } from '../runtime-store.mjs';
import { FORBIDDEN_WALKER_SPECS, WORKSPACE_ROOT, tryParseJsonOutput } from './shared.mjs';

const execFileAsync = promisify(execFile);

function resolveJsScriptFromWindowsCmdShim(cmdFilePath) {
  try {
    const content = readFileSync(cmdFilePath, 'utf8');
    const dir = path.dirname(cmdFilePath);
    const re = /"%dp0%\\([^"\r\n]+?\.(?:m|c)?js)"|"%~dp0([^"\r\n]+?\.(?:m|c)?js)"/gi;
    let match;
    while ((match = re.exec(content)) !== null) {
      const rel = (match[1] || match[2] || '').replace(/^\\+/, '').replaceAll('\\', path.sep);
      if (!rel) continue;
      const cand = path.resolve(dir, rel);
      if (existsSync(cand)) return cand;
    }
  } catch {
    // ignore shim parse errors
  }
  return null;
}

function findExecutableInPath(binName, { env = process.env, platform = process.platform } = {}) {
  const pathEnv = env?.PATH || env?.Path || '';
  if (!pathEnv) return null;
  const dirs = String(pathEnv).split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts = platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const cand = path.join(dir, `${binName}${ext}`);
      try {
        if (existsSync(cand) && statSync(cand).isFile()) return cand;
      } catch {
        // continue
      }
    }
  }
  return null;
}

function buildResolvedBinFromFile(absPath, { platform = process.platform } = {}) {
  let targetPath = absPath;
  try {
    targetPath = realpathSync(absPath);
  } catch {
    targetPath = absPath;
  }
  if (/\.(?:m|c)?js$/i.test(targetPath)) {
    return {
      ok: true,
      command: process.execPath,
      prefixArgs: [targetPath],
      scriptPath: targetPath,
      packageRoot: path.resolve(path.dirname(targetPath), '..'),
      useCmdShell: false,
    };
  }
  if (/\.(?:cmd|bat)$/i.test(absPath)) {
    const extractedJs = resolveJsScriptFromWindowsCmdShim(absPath);
    if (extractedJs) {
      return {
        ok: true,
        command: process.execPath,
        prefixArgs: [extractedJs],
        scriptPath: extractedJs,
        packageRoot: path.resolve(path.dirname(extractedJs), '..'),
        useCmdShell: false,
      };
    }
    return {
      ok: true,
      command: absPath,
      prefixArgs: [],
      scriptPath: absPath,
      packageRoot: null,
      useCmdShell: platform === 'win32',
    };
  }
  const maybePkgRoot = existsSync(path.resolve(path.dirname(targetPath), '..', 'assets', 'persona-template.md'))
    ? path.resolve(path.dirname(targetPath), '..')
    : null;
  return {
    ok: true,
    command: absPath,
    prefixArgs: [],
    scriptPath: targetPath,
    packageRoot: maybePkgRoot,
    useCmdShell: false,
  };
}

/**
 * 解析 blindwalk-run CLI 调用方式（零硬编码本机路径；支持显式参数、环境变量、npm 依赖、相邻工作区与 PATH/Windows .cmd 垫片反解）。
 */
export function resolveBlindwalkBin({ blindwalkBin = null, env = process.env, platform = process.platform } = {}) {
  const explicit = blindwalkBin || env?.STUDIO_BLINDWALK_RUN_BIN || env?.BLINDWALK_RUN_BIN || null;
  if (explicit) {
    const abs = path.resolve(String(explicit));
    if (!existsSync(abs)) {
      return {
        ok: false,
        command: null,
        prefixArgs: [],
        scriptPath: null,
        packageRoot: null,
        useCmdShell: false,
        reason: `指定的 blindwalk-run 路径不存在：${explicit}`,
      };
    }
    return buildResolvedBinFromFile(abs, { platform });
  }

  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve('@ifoohoo/skill-family-usability/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['blindwalk-run'];
    if (binRel) {
      const binAbs = path.resolve(path.dirname(pkgPath), binRel);
      if (existsSync(binAbs)) {
        return {
          ok: true,
          command: process.execPath,
          prefixArgs: [binAbs],
          scriptPath: binAbs,
          packageRoot: path.dirname(pkgPath),
          useCmdShell: false,
        };
      }
    }
  } catch {
    // fallback to sibling workspace or PATH
  }

  const parentRoot = path.resolve(WORKSPACE_ROOT, '..');
  const siblingCandidates = [
    path.join(parentRoot, 'skill-family-usability', 'packages', 'skill-family-usability', 'bin', 'blindwalk-run.mjs'),
  ];
  try {
    const entries = readdirSync(parentRoot, { withFileTypes: true })
      .filter(ent => ent.isDirectory() && /^skill-family-usability(?:-|$)/.test(ent.name) && ent.name !== 'skill-family-usability')
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      siblingCandidates.push(
        path.join(parentRoot, ent.name, 'packages', 'skill-family-usability', 'bin', 'blindwalk-run.mjs'),
      );
    }
  } catch {}
  for (const cand of siblingCandidates) {
    if (existsSync(cand)) {
      return {
        ok: true,
        command: process.execPath,
        prefixArgs: [cand],
        scriptPath: cand,
        packageRoot: path.resolve(path.dirname(cand), '..'),
        useCmdShell: false,
      };
    }
  }

  const fromPath = findExecutableInPath('blindwalk-run', { env, platform });
  if (fromPath) {
    return buildResolvedBinFromFile(fromPath, { platform });
  }

  return {
    ok: true,
    command: 'blindwalk-run',
    prefixArgs: [],
    scriptPath: null,
    packageRoot: null,
    useCmdShell: false,
  };
}

/**
 * 解析 @ifoohoo/web-capture 可选路径（交由 blindwalk-run 使用）。
 */
export function resolveWebCaptureBin({ webCaptureBin = null, env = process.env } = {}) {
  const explicit = webCaptureBin || env?.STUDIO_WEB_CAPTURE_BIN || env?.WEB_CAPTURE_BIN || null;
  if (explicit) {
    const abs = path.resolve(String(explicit));
    return existsSync(abs) ? abs : null;
  }

  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve('@ifoohoo/web-capture/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    const binRel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['web-capture'];
    if (binRel) {
      const binAbs = path.resolve(path.dirname(pkgPath), binRel);
      if (existsSync(binAbs)) return binAbs;
    }
  } catch {
    // fallback to sibling workspace
  }

  const siblingCandidates = [
    path.resolve(WORKSPACE_ROOT, '..', '..', 'artifact-ecosystem', 'e2e-test', 'packages', 'web-capture', 'bin', 'web-capture.mjs'),
    path.resolve(WORKSPACE_ROOT, '..', 'e2e-test', 'packages', 'web-capture', 'bin', 'web-capture.mjs'),
  ];
  for (const cand of siblingCandidates) {
    if (existsSync(cand)) return cand;
  }
  return null;
}

/**
 * 校验并解析 L-C 无头盲测适配器模块路径（Studio 后端强制仅允许 L-C）。
 */
export function resolveLcWalkerModule({ walkerModulePath = null, env = process.env } = {}) {
  const raw = walkerModulePath ?? env?.STUDIO_WEB_USABILITY_WALKER_MODULE ?? env?.BLINDWALK_LC_WALKER_MODULE ?? null;
  if (!raw || !String(raw).trim()) {
    return {
      ok: false,
      errorCode: 'LC_WALKER_UNCONFIGURED',
      statusCode: 400,
      message: '未配置 L-C 无头盲测适配器模块（请配置 STUDIO_WEB_USABILITY_WALKER_MODULE 或在服务选项中提供 walkerModulePath；Studio 后端仅允许 L-C 隔离模式）。',
    };
  }
  const trimmed = String(raw).trim();
  if (FORBIDDEN_WALKER_SPECS.has(trimmed.toLowerCase())) {
    return {
      ok: false,
      errorCode: 'ONLY_LC_ALLOWED',
      statusCode: 400,
      message: `Studio 后端仅允许 L-C 无头隔离盲测适配器，已拒绝非 L-C 模式：${trimmed}`,
    };
  }
  const abs = path.resolve(trimmed);
  if (!existsSync(abs)) {
    return {
      ok: false,
      errorCode: 'LC_WALKER_NOT_FOUND',
      statusCode: 400,
      message: `指定的 L-C 盲测适配器模块不存在：${trimmed}`,
    };
  }
  const st = statSync(abs);
  if (!st.isFile()) {
    return {
      ok: false,
      errorCode: 'LC_WALKER_INVALID',
      statusCode: 400,
      message: `指定的 L-C 盲测适配器路径不是文件：${trimmed}`,
    };
  }
  return { ok: true, walkerModulePath: abs };
}

export async function execBlindwalkCli({ args, blindwalkBin = null, env = process.env, timeoutMs = 180000 }) {
  const resolved = resolveBlindwalkBin({ blindwalkBin, env });
  if (!resolved.ok) {
    return {
      ok: false,
      exitCode: 2,
      parsed: null,
      stdout: '',
      stderr: resolved.reason,
      errorCode: 'BLINDWALK_BIN_MISSING',
    };
  }
  const fullArgs = [...resolved.prefixArgs, ...args];
  const spawnCmd = resolved.useCmdShell ? (env?.ComSpec || 'cmd.exe') : resolved.command;
  const spawnArgs = resolved.useCmdShell ? ['/d', '/s', '/c', resolved.command, ...fullArgs] : fullArgs;
  try {
    const res = await execFileAsync(spawnCmd, spawnArgs, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      env: buildStudioChildEnv(env),
      windowsHide: true,
    });
    const parsed = tryParseJsonOutput(res.stdout) || tryParseJsonOutput(res.stderr);
    return {
      ok: true,
      exitCode: 0,
      parsed,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
    };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return {
        ok: false,
        exitCode: 4,
        parsed: null,
        stdout: '',
        stderr: '未找到 blindwalk-run 可执行命令，请先安装 @ifoohoo/skill-family-usability 或设置 STUDIO_BLINDWALK_RUN_BIN。',
        errorCode: 'BLINDWALK_BIN_MISSING',
      };
    }
    const stdout = err?.stdout || '';
    const stderr = err?.stderr || err?.message || '';
    const parsed = tryParseJsonOutput(stdout) || tryParseJsonOutput(stderr);
    return {
      ok: false,
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      parsed,
      stdout,
      stderr,
      errorCode: parsed?.errorCode || null,
    };
  }
}

export async function invokeBlindwalkGate({ runDir, blindwalkBin = null, env = process.env }) {
  const cliRes = await execBlindwalkCli({
    args: ['gate', '--out-dir', runDir],
    blindwalkBin,
    env,
    timeoutMs: 30000,
  });
  if (cliRes.parsed && typeof cliRes.parsed.stageDecision === 'string') {
    return { ok: true, fromCli: true, result: cliRes.parsed };
  }
  return { ok: false, fromCli: false, result: null, error: cliRes.stderr || 'blindwalk-run gate 未返回合法 JSON' };
}
