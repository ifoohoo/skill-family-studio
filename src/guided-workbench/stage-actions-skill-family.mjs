// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 技能族核心确定性治理工序处理器（独立策略模块：coreCheck / synth / relock / deps_install / build / docs_site / audit）。

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { runCoreCheck, runRelock } from 'skill-family-engineering-kit';
import { buildAugmentedToolEnv, locateStudioTool } from './tool-locator.mjs';

export const SKILL_FAMILY_STAGE_ACTION_IDS = new Set([
  'foundation_core_check',
  'project_synth',
  'foundation_relock',
  'deps_install_controlled',
  'public_package_build',
  'docs_site_check',
  'docs_site_refresh_lock',
  'skill_family_audit',
]);

async function hasPackageScript(repoReal, scriptName) {
  try {
    const pkgPath = join(repoReal, 'package.json');
    if (!existsSync(pkgPath)) return false;
    const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
    return Boolean(pkg?.scripts && typeof pkg.scripts[scriptName] === 'string');
  } catch {
    return false;
  }
}

export async function runSkillFamilyStageAction({
  actionId,
  repoReal,
  execRoot,
  params = {},
  env = process.env,
  emitLines,
  runProc,
}) {
  if (actionId === 'foundation_core_check') {
    emitLines('stdout', '正在执行 Foundation 闭世界与受管文件锁核验 (runCoreCheck)...\n');
    const report = await runCoreCheck({ root: execRoot, allowGitSpawn: false });
    const findings = Array.isArray(report?.findings) ? report.findings : [];
    emitLines('stdout', `核验结果: ${report?.ok ? 'PASS' : 'FAIL'} | 发现项 ${findings.length} 条\n`);
    for (const f of findings.slice(0, 25)) {
      emitLines('stderr', `  - [${f.kind || 'finding'}] ${f.path || ''} ${f.message || ''}\n`);
    }
    const exitCode = report?.ok ? 0 : 1;
    return {
      exitCode,
      summary: exitCode === 0 ? 'Foundation 闭世界核验通过' : `Foundation 核验发现 ${findings.length} 项待处理`,
    };
  }

  if (actionId === 'foundation_relock') {
    emitLines('stdout', '正在刷新受管文件摘要锁 (skill-family-engineering-kit runRelock)...\n');
    const res = await runRelock({ root: repoReal });
    emitLines('stdout', `重锁完成: lockVersion=${res?.lock?.lockVersion ?? 'ok'}\n`);
    return { exitCode: 0, summary: `已完成受管文件重锁（版本 ${res?.lock?.lockVersion ?? 'ok'}）` };
  }

  if (actionId === 'project_synth' || actionId === 'public_package_build') {
    const scriptName = actionId === 'project_synth' ? 'synth' : 'build';
    if (actionId === 'project_synth' && !existsSync(join(repoReal, '.projenrc.js'))) {
      emitLines('stderr', '当前仓库不存在 .projenrc.js，无法执行 projen synth。\n');
      return { exitCode: 1, summary: '缺少 .projenrc.js，已跳过 synth' };
    }
    if (!(await hasPackageScript(repoReal, scriptName))) {
      emitLines('stderr', `当前仓库 package.json 未声明 scripts.${scriptName}。\n`);
      return { exitCode: 1, summary: `未声明 scripts.${scriptName}` };
    }
    const pnpmTool = locateStudioTool('pnpm', { repoReal, env });
    const npmTool = pnpmTool.found ? pnpmTool : locateStudioTool('npm', { repoReal, env });
    if (!npmTool.found) {
      emitLines('stderr', '未在 PATH 中找到 pnpm 或 npm。\n');
      return { exitCode: 1, summary: '缺少 pnpm / npm 运行环境' };
    }
    const args = [...npmTool.argsPrefix, 'run', scriptName];
    emitLines('stdout', `$ ${pnpmTool.found ? 'pnpm' : 'npm'} run ${scriptName}\n`);
    const proc = await runProc({
      command: npmTool.command,
      args,
      cwd: repoReal,
      env: buildAugmentedToolEnv(env),
      timeoutMs: 120000,
      onStdoutChunk: txt => emitLines('stdout', txt),
      onStderrChunk: txt => emitLines('stderr', txt),
    });
    return {
      exitCode: proc.exitCode,
      summary: proc.exitCode === 0 ? `scripts.${scriptName} 执行通过` : `scripts.${scriptName} 退出码 ${proc.exitCode}`,
    };
  }

  if (actionId === 'deps_install_controlled') {
    if (params?.hitlConfirmed !== true) {
      emitLines('stderr', '受控依赖安装需要显式人工确认（hitlConfirmed: true）。\n');
      return { exitCode: 1, summary: '缺少人工确认，已拒止依赖安装' };
    }
    const usePnpm = existsSync(join(repoReal, 'pnpm-lock.yaml')) || existsSync(join(repoReal, 'pnpm-workspace.yaml'));
    const tool = locateStudioTool(usePnpm ? 'pnpm' : 'npm', { repoReal, env });
    if (!tool.found) {
      emitLines('stderr', `未找到 ${usePnpm ? 'pnpm' : 'npm'} 可执行文件。\n`);
      return { exitCode: 1, summary: '缺少包管理器环境' };
    }
    const installArgs = [...tool.argsPrefix, 'install'];
    emitLines('stdout', `$ ${usePnpm ? 'pnpm' : 'npm'} install（受控人工授权，已透传本地代理配置）\n`);
    const proc = await runProc({
      command: tool.command,
      args: installArgs,
      cwd: repoReal,
      env: buildAugmentedToolEnv(env, { includeProxy: true }),
      timeoutMs: 180000,
      onStdoutChunk: txt => emitLines('stdout', txt),
      onStderrChunk: txt => emitLines('stderr', txt),
    });
    return {
      exitCode: proc.exitCode,
      summary: proc.exitCode === 0 ? '受控依赖安装完成' : `依赖安装失败（退出码 ${proc.exitCode}）`,
    };
  }

  if (actionId === 'docs_site_check' || actionId === 'docs_site_refresh_lock') {
    if (!existsSync(join(repoReal, 'public-release.json'))) {
      emitLines('stderr', '当前仓库未声明 public-release.json，不适用公开文档站门禁。\n');
      return { exitCode: 1, summary: '未声明 public-release.json' };
    }
    const docTool = locateStudioTool('skill-family-doc-render', { repoReal, env });
    if (!docTool.found) {
      emitLines('stderr', '未在项目依赖、PATH 或宿主插件目录中定位到 skill-family-doc-render，请先安装文档渲染工具。\n');
      return { exitCode: 1, summary: '未安装 skill-family-doc-render' };
    }
    const repoArg = basename(repoReal);
    if (actionId === 'docs_site_refresh_lock') {
      if (params?.hitlConfirmed !== true) {
        emitLines('stderr', '刷新文档站覆盖锁需要人工二次确认（hitlConfirmed: true）。\n');
        return { exitCode: 1, summary: '缺少人工确认' };
      }
      const args = [...docTool.argsPrefix, '--refresh-coverage', '--repo', repoArg];
      emitLines('stdout', `$ skill-family-doc-render --refresh-coverage --repo ${repoArg}\n`);
      const proc = await runProc({
        command: docTool.command,
        args,
        cwd: repoReal,
        env: buildAugmentedToolEnv(env),
        timeoutMs: 90000,
        onStdoutChunk: txt => emitLines('stdout', txt),
        onStderrChunk: txt => emitLines('stderr', txt),
      });
      return {
        exitCode: proc.exitCode,
        summary: proc.exitCode === 0 ? '文档站覆盖锁刷新完成' : `覆盖锁刷新失败（退出码 ${proc.exitCode}）`,
      };
    }

    // 纯只读检查：在 mkdtemp 隔离目录中渲染预演，绝不写入兄弟文档站目录
    const isolatedOutDir = await mkdtemp(join(tmpdir(), 'studio-docs-check-'));
    try {
      const checks = [
        ['--check-project', '--repo', repoArg],
        ['--check-layout', '--repo', repoArg],
        ['--check-stale-limits', '--repo', repoArg],
      ];
      let finalExit = 0;
      for (const sub of checks) {
        emitLines('stdout', `$ skill-family-doc-render ${sub.join(' ')}\n`);
        const proc = await runProc({
          command: docTool.command,
          args: [...docTool.argsPrefix, ...sub],
          cwd: repoReal,
          env: buildAugmentedToolEnv(env, { extraEnv: { STUDIO_DOCS_ISOLATED_OUT: isolatedOutDir } }),
          timeoutMs: 60000,
          onStdoutChunk: txt => emitLines('stdout', txt),
          onStderrChunk: txt => emitLines('stderr', txt),
        });
        if (proc.exitCode !== 0) finalExit = proc.exitCode;
      }
      return {
        exitCode: finalExit,
        summary: finalExit === 0 ? '公开文档站三项只读检查全部通过' : `文档站检查发现问题（退出码 ${finalExit}）`,
      };
    } finally {
      await rm(isolatedOutDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (actionId === 'skill_family_audit') {
    const auditTool = locateStudioTool('skill-family-audit', { repoReal, env });
    if (!auditTool.found) {
      emitLines('stderr', '未检测到本机 skill-family-audit CLI，请确认已安装 skill-family-audit 插件或依赖。\n');
      return { exitCode: 1, summary: '未检测到 skill-family-audit CLI' };
    }
    const mode = params?.auditMode === 'release' ? 'release' : 'conformance';
    const args = [...auditTool.argsPrefix, mode, '--root', repoReal, '--json'];
    emitLines('stdout', `$ skill-family-audit ${mode} --root . --json\n`);
    const proc = await runProc({
      command: auditTool.command,
      args,
      cwd: repoReal,
      env: buildAugmentedToolEnv(env),
      timeoutMs: 90000,
      onStdoutChunk: txt => emitLines('stdout', txt),
      onStderrChunk: txt => emitLines('stderr', txt),
    });
    return {
      exitCode: proc.exitCode,
      summary: proc.exitCode === 0 ? `skill-family-audit (${mode}) 审计通过` : `skill-family-audit (${mode}) 发现阻塞项（退出码 ${proc.exitCode}）`,
    };
  }

  return { exitCode: 1, summary: `未知技能族工序：${actionId}` };
}
