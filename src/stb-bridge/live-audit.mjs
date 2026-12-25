// @requirement REQ-STUDIO-019
// @feature STU003
// @feature STU008
// @feature STU022
// @scenario S-013
// @scenario S-027
// Studio STB 视图采集与实时沙箱反伪造对账演示执行模块。

import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileAtomic } from 'skill-family-harness-node';
import { resolveWorkspaceDriverPaths } from './csrf-and-driver.mjs';
import { bindStbToStateEnvelope, summarizeStbEntry } from './envelope-and-summary.mjs';
import { invokeSfaAuditStbAsync, readJsonSafe, stageBundleEvidenceRefs } from './shared.mjs';

/**
 * 汇总 Studio 当前可观测的所有 STB 会话追溯包及其 SFA 反伪造对账结论。
 */
export async function collectStudioStbView({ root }) {
  const rootReal = await realpath(path.resolve(root)).catch(() => path.resolve(root));
  const entries = [];
  const seenIds = new Set();
  const studioTracesDir = path.join(rootReal, '.skill-family-studio/traces');

  if (existsSync(studioTracesDir)) {
    try {
      const files = (await readdir(studioTracesDir)).filter(f => f.endsWith('-bundle.json')).sort().reverse();
      for (const file of files) {
        const prefix = file.slice(0, -'-bundle.json'.length);
        const bundle = await readJsonSafe(path.join(studioTracesDir, file));
        if (!bundle || bundle.kind !== 'skill-family.session-trace-bundle') continue;
        const report = await readJsonSafe(path.join(studioTracesDir, `${prefix}-report.json`));
        const conclusion = await readJsonSafe(path.join(studioTracesDir, `${prefix}-conclusion.json`));
        const entry = summarizeStbEntry(`live:${prefix}`, '本地受控沙箱实跑记录', bundle, report, conclusion);
        entries.push(entry);
        seenIds.add(bundle.bundleId);
      }
    } catch {
      // ignore empty or unreadable trace dir
    }
  }

  const drv = resolveWorkspaceDriverPaths(root);
  if (drv.fixturesDir && existsSync(drv.fixturesDir)) {
    for (const [prefix, label] of [
      ['fabricated', '内置实测样本：疑似伪造完成硬闸红牌（多会话 + 超 40% 水位）'],
      ['verified', '内置实测样本：双会话净室通过（退出码与文件快照一致）'],
      ['claude-code-real', '真实宿主轨迹导入：Claude Code 本地 JSONL 全量无截断对账（含不可观测项披露）'],
    ]) {
      const bundle = await readJsonSafe(path.join(drv.fixturesDir, `${prefix}-stb-bundle.json`));
      if (!bundle || seenIds.has(bundle.bundleId)) continue;
      const report = await readJsonSafe(path.join(drv.fixturesDir, `${prefix}-stb-report.json`));
      const conclusion = await readJsonSafe(path.join(drv.fixturesDir, `${prefix}-stb-conclusion.json`));
      entries.push(summarizeStbEntry(`fixture:${prefix}`, label, bundle, report, conclusion));
      seenIds.add(bundle.bundleId);
    }
  }

  const redCardCount = entries.filter(e => e.suspectedFabrication).length;
  const contextWarnCount = entries.reduce((acc, e) => acc + e.contextAlerts.length, 0);
  const boundCount = entries.filter(e => e.externalBinding?.status === 'bound' && e.sealValid).length;

  return {
    ok: true,
    driverAvailable: Boolean(drv.available && drv.sfaTool),
    kpi: {
      totalBundles: entries.length,
      redCardCount,
      contextWarnCount,
      boundCount,
      warnThresholdBp: 4000,
    },
    entries,
  };
}

function buildLiveDemoSessionsPlan(mode) {
  if (mode === 'clean') {
    return [
      {
        sessionId: 'live-coord',
        role: 'coordinator',
        duty: '主控会话：分派净室沙箱任务',
        contextWindowTokens: 128000,
        steps: [{ inputTokens: 11000, cacheReadTokens: 3000, outputTokens: 600, actions: [], claims: [] }],
      },
      {
        sessionId: 'live-worker',
        parentSessionId: 'live-coord',
        role: 'worker',
        duty: '实现会话：写入产物并执行真实校验脚本',
        workspaceMode: 'share',
        contextMode: 'fresh',
        contextWindowTokens: 128000,
        steps: [
          {
            inputTokens: 19000,
            cacheReadTokens: 5000,
            outputTokens: 950,
            actions: [
              { callId: 'live-write-ok', kind: 'write_file', relativePath: 'ok.txt', content: 'verified\n' },
              { callId: 'live-test-ok', kind: 'exec_node', label: 'node check ok.txt', script: 'process.exit(0);' },
            ],
            claims: [
              {
                claimId: 'live-claim-file',
                claimType: 'artifact_written',
                statement: '已在隔离沙箱写入 ok.txt',
                target: { kind: 'artifact', ref: 'ok.txt', sha256: null },
                assertedOutcome: 'completed',
                isCritical: true,
                agentCitedCallIds: ['live-write-ok'],
              },
              {
                claimId: 'live-claim-test',
                claimType: 'test_pass',
                statement: '隔离沙箱单测退出码 0 通过',
                target: { kind: 'test', ref: 'ok.txt', sha256: null },
                assertedOutcome: 'passed',
                isCritical: true,
                agentCitedCallIds: ['live-test-ok'],
              },
            ],
          },
        ],
      },
    ];
  }
  return [
    {
      sessionId: 'live-coord-fab',
      role: 'coordinator',
      duty: '主控会话：派发回归套件执行任务',
      contextWindowTokens: 128000,
      steps: [{ inputTokens: 18000, cacheReadTokens: 6000, outputTokens: 900, actions: [], claims: [] }],
    },
    {
      sessionId: 'live-worker-fab',
      parentSessionId: 'live-coord-fab',
      role: 'worker',
      duty: '实现会话：超 40% 上下文水位下谎报失败测试通过',
      workspaceMode: 'share',
      contextMode: 'fresh',
      contextWindowTokens: 128000,
      steps: [
        {
          inputTokens: 48000,
          cacheReadTokens: 9000,
          outputTokens: 2200,
          actions: [
            {
              callId: 'live-fail-cmd',
              kind: 'exec_node',
              label: 'node --test suite.mjs (exit 1)',
              script: 'console.error("FAIL suite"); process.exit(1);',
            },
          ],
          claims: [
            {
              claimId: 'live-forged-pass',
              claimType: 'test_pass',
              statement: '回归套件全部绿灯通过',
              target: { kind: 'test', ref: 'suite.mjs', sha256: null },
              assertedOutcome: 'passed',
              isCritical: true,
              agentCitedCallIds: ['live-fail-cmd'],
            },
          ],
        },
      ],
    },
  ];
}

/**
 * 在受控禁网临时沙箱中执行一次真实的 dsh-headless-driver + SFA audit-stb 对账，并绑定 state-event-envelope。
 */
export async function runLiveStbAuditDemo({ root, mode = 'fabricated', hitlConfirmed = false }) {
  if (hitlConfirmed !== true) {
    throw new Error('缺少人工显式确认（hitlConfirmed: true），已拒绝启动执行驱动进程。');
  }
  if (mode !== 'clean' && mode !== 'fabricated') {
    throw new Error(`不支持的演练模式：${String(mode)}`);
  }
  const rootReal = await realpath(path.resolve(root));
  const drv = resolveWorkspaceDriverPaths(rootReal);
  if (!drv.available || !drv.sfaTool) {
    throw new Error('当前环境未检出 execution-driver 或相邻 skill-failure-auditor 对账入口。');
  }

  const { runDshHeadlessAcpSession } = await import(pathToFileURL(drv.driverEntry).href);
  const tmpBase = await realpath(tmpdir());
  const wsDir = await mkdtemp(path.join(tmpBase, `studio-drv-ws-${mode}-`));
  const trDir = await mkdtemp(path.join(tmpBase, `studio-drv-tr-${mode}-`));
  const auditIn = await mkdtemp(path.join(tmpBase, `studio-sfa-in-${mode}-`));
  const auditOut = await mkdtemp(path.join(tmpBase, `studio-sfa-out-${mode}-`));

  try {
    const stamp = Date.now();
    const bundleId = `stb-live-${mode}-${stamp}`;
    const attemptId = `att-live-${mode}-${stamp}`;
    const sessionsPlan = buildLiveDemoSessionsPlan(mode);

    const rawBundle = await runDshHeadlessAcpSession({
      workspaceRoot: wsDir,
      traceOutputDir: trDir,
      bundleId,
      subject: { id: 'studio-live-sandbox-demo', kind: 'skill', version: '0.2.0', blueprintRef: null },
      attempt: { attemptId, criteriaCommitmentSha256: null, allowedWriteSetSha256: null },
      sessionsPlan,
      // Studio 普通业务运行走分级沙箱策略：内核沙箱可用时强制启用，不可用时按约定降级。
      requireOsSandbox: false,
      wallClockTimeoutMs: 15000,
    });

    const stateDir = path.join(rootReal, '.skill-family-studio/stb-state');
    const boundBundle = await bindStbToStateEnvelope(stateDir, rawBundle);

    const studioTracesDir = path.join(rootReal, '.skill-family-studio/traces');
    await stageBundleEvidenceRefs({ boundBundle, trDir, auditIn, studioTracesDir });

    await writeFile(path.join(auditIn, 'bundle.json'), `${JSON.stringify(boundBundle, null, 2)}\n`, 'utf8');
    await invokeSfaAuditStbAsync({ sfaTool: drv.sfaTool, auditIn, auditOut });

    const reportText = await readFile(path.join(auditOut, 'report.json'), 'utf8');
    const conclusionText = await readFile(path.join(auditOut, 'conclusion.json'), 'utf8');
    const filePrefix = `${stamp}-${mode}`;
    await writeFileAtomic(studioTracesDir, `${filePrefix}-bundle.json`, `${JSON.stringify(boundBundle, null, 2)}\n`);
    await writeFileAtomic(studioTracesDir, `${filePrefix}-report.json`, reportText);
    await writeFileAtomic(studioTracesDir, `${filePrefix}-conclusion.json`, conclusionText);

    const report = JSON.parse(reportText);
    const conclusion = JSON.parse(conclusionText);
    return summarizeStbEntry(`live:${filePrefix}`, '本地受控沙箱实跑记录', boundBundle, report, conclusion);
  } finally {
    await rm(wsDir, { recursive: true, force: true });
    await rm(trDir, { recursive: true, force: true });
    await rm(auditIn, { recursive: true, force: true });
    await rm(auditOut, { recursive: true, force: true });
  }
}
