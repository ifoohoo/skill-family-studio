// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

/**
 * 共享事务回滚三表收口编排器 + 人类原生终端 CLI（skill-family-studio txn list / txn rollback）：
 * - 统一执行 discardTransaction (严格 CAS) + clearPendingConfirmForTxn + revertReviewRevisionToChangesRequested；
 * - CLI rollback 前检查 locked_consumer、活跃本地守护进程 /api/studio/txn/status 写租约避让及 .agents/ 路径红线；
 * - 严禁触碰 .agents/** 或修改急救锁文件。
 */

import { lstat, readFile, realpath } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  readStudioReviewStore,
  revertReviewRevisionToChangesRequested,
  writeStudioReviewStore,
} from '../review-state.mjs';
import {
  assertSafePathWithinBase,
  clearPendingConfirmForTxn,
  readUiState,
  resolveStudioRuntimeLayout,
} from '../runtime-store.mjs';
import { discardTransaction, listTransactions, readTransactionRecord } from './transaction.mjs';

function assertNoClientReviewBypassOptions(extra = {}) {
  const forbiddenKeys = [
    'skipReview', 'bypassReview', 'forceApprove', 'autoApprove',
    'skipReviewRevert', 'skipRevert', 'forcePreserveApproved', 'forceApproveReview',
  ];
  const hitKeys = Object.keys(extra || {}).filter(key => (
    forbiddenKeys.includes(key)
    || /^(?:skip|bypass|force|auto).*(?:review|approve|revert)/i.test(key)
  ));
  if (hitKeys.length > 0) {
    const err = new Error(`服务端拒绝客户端免审/跳过审阅回退开关：${hitKeys.join('、')}。`);
    err.statusCode = 400;
    err.code = 'CLIENT_REVIEW_BYPASS_FORBIDDEN';
    throw err;
  }
}

export async function discardTransactionAndCleanup({
  rootReal,
  activeRoot = rootReal,
  reviewsPath = undefined,
  homeDir = undefined,
  runtimeBaseDir = null,
  txnId,
  paths = null,
  includeUnattributed = false,
  repoId = null,
  legacyFallbackRoot = null,
  defaultPrimaryRepoId = null,
  enqueueWrite = async (fn) => fn(),
  ...extraOptions
} = {}) {
  assertNoClientReviewBypassOptions(extraOptions);
  const discardRes = await discardTransaction({
    rootReal,
    repoId,
    runtimeBaseDir,
    homeDir,
    txnId,
    paths,
    includeUnattributed: Boolean(includeUnattributed),
  });

  let pendingConfirmCount = null;
  let revertedReviewTargets = [];
  let preservedApprovedTargets = [];
  let reviewRevertError = null;

  if (discardRes.ok) {
    const cleared = await clearPendingConfirmForTxn({
      workspaceRoot: rootReal,
      homeDir,
      runtimeBaseDir,
      txnId,
      paths,
      reason: 'discarded',
    }).catch(() => null);
    if (cleared) pendingConfirmCount = cleared.pendingConfirmCount;

    try {
      await enqueueWrite(async () => {
        const revStore = await readStudioReviewStore(activeRoot, {
          reviewsPath,
          homeDir,
          runtimeBaseDir,
          legacyFallbackRoot,
          defaultPrimaryRepoId,
        });
        const reverted = revertReviewRevisionToChangesRequested(revStore, {
          repoId,
          targets: [...new Set([
            ...(Array.isArray(cleared?.item?.reviewTargets) ? cleared.item.reviewTargets : []),
            ...(Array.isArray(discardRes.txn?.reviewTargets) ? discardRes.txn.reviewTargets : []),
            ...(Array.isArray(discardRes.txn?.confirmApprovedTargets) ? discardRes.txn.confirmApprovedTargets : []),
          ])],
          txnId,
          repoReal: rootReal,
          revertedPaths: [
            ...(Array.isArray(discardRes.restoredPaths) ? discardRes.restoredPaths : []),
            ...(Array.isArray(discardRes.removedPaths) ? discardRes.removedPaths : []),
          ],
          allChangedPaths: Array.isArray(discardRes.txn?.changes)
            ? discardRes.txn.changes.map(ch => ch?.relPath).filter(Boolean)
            : [],
        });
        if (reverted.revertedTargets.length > 0) {
          await writeStudioReviewStore(activeRoot, revStore, {
            reviewsPath,
            homeDir,
            runtimeBaseDir,
          });
          revertedReviewTargets = reverted.revertedTargets;
          preservedApprovedTargets = Array.isArray(reverted.preservedApprovedTargets)
            ? reverted.preservedApprovedTargets
            : [];
        }
      });
    } catch (err) {
      reviewRevertError = {
        code: String(err?.code || 'REVIEW_REVERT_FAILED'),
        message: String(err?.message || err || '审阅状态回退失败'),
      };
    }
  }

  return {
    ...discardRes,
    ...(reviewRevertError ? {
      ok: false,
      statusCode: 500,
      code: reviewRevertError.code,
      message: reviewRevertError.message,
      error: reviewRevertError.message,
    } : {}),
    ...(pendingConfirmCount !== null ? { pendingConfirmCount } : {}),
    ...(revertedReviewTargets.length > 0 ? { revertedReviewTargets } : {}),
    ...(preservedApprovedTargets.length > 0 ? { preservedApprovedTargets } : {}),
    ...(reviewRevertError ? { reviewRevertError, reviewRevertOk: false } : { reviewRevertOk: true }),
  };
}

function queryLocalTxnStatus(port, timeoutMs = 1500) {
  return new Promise((resolveReq) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/api/studio/txn/status',
        method: 'GET',
        headers: { 'X-Studio-Request': '1' },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try {
            resolveReq(JSON.parse(raw));
          } catch {
            resolveReq(null);
          }
        });
      },
    );
    req.on('error', () => resolveReq(null));
    req.on('timeout', () => {
      req.destroy();
      resolveReq(null);
    });
    req.end();
  });
}

async function detectLiveDaemonWriteLeaseBusy(layout) {
  const ports = new Set();
  for (const filePath of [layout.daemonLockFile, layout.daemonIndexFile]) {
    if (!filePath) continue;
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8'));
      if (Number.isInteger(parsed?.port) && parsed.port > 0) ports.add(parsed.port);
      if (parsed?.daemons && typeof parsed.daemons === 'object') {
        for (const item of Object.values(parsed.daemons)) {
          if (item?.rootDigest === layout.rootDigest && Number.isInteger(item?.port) && item.port > 0) {
            ports.add(item.port);
          }
        }
      }
    } catch {
      // 无活跃守护进程记录时跳过
    }
  }
  for (const port of ports) {
    const status = await queryLocalTxnStatus(port);
    if (status?.ok && status?.lease?.busy === true) {
      return { busy: true, port, lease: status.lease };
    }
  }
  return { busy: false, port: null, lease: null };
}

export async function assertTxnRollbackPathsSafe(rootReal, txnRecord) {
  const changes = Array.isArray(txnRecord?.changes) ? txnRecord.changes : [];
  const makeSymlinkError = label => {
    const err = new Error(`检测到符号链接${label}，已拒绝执行事务回滚。`);
    err.statusCode = 403;
    err.code = 'SYMLINK_FORBIDDEN_IN_ROLLBACK';
    return err;
  };
  const rawRoots = [resolve(String(rootReal))];
  if (txnRecord?.execRoot) {
    const execRaw = resolve(String(txnRecord.execRoot));
    if (execRaw !== rawRoots[0]) rawRoots.push(execRaw);
  }
  const rootsToCheck = [];
  for (const rawRoot of rawRoots) {
    try {
      const st = await lstat(rawRoot);
      if (st.isSymbolicLink()) throw makeSymlinkError(`仓库根目录 "${rawRoot}"`);
    } catch (statErr) {
      if (statErr?.code !== 'ENOENT') throw statErr;
    }
    const absRoot = await realpath(rawRoot).catch(() => rawRoot);
    try {
      await assertSafePathWithinBase(absRoot, absRoot);
    } catch (safeErr) {
      if (safeErr?.code === 'SYMLINK_FORBIDDEN') throw makeSymlinkError(`仓库根目录 "${rawRoot}"`);
      throw safeErr;
    }
    if (!rootsToCheck.includes(absRoot)) rootsToCheck.push(absRoot);
  }
  const rootRealAbs = rootsToCheck[0];
  const targetBase = rootsToCheck[rootsToCheck.length - 1];
  for (const ch of changes) {
    const rel = String(ch?.relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.split('/').includes('..') || rel === '.agents' || rel.startsWith('.agents/')) {
      const err = new Error(`检测到受禁或越界回滚路径 "${rel}"，已拒绝执行事务回滚。`);
      err.statusCode = 403;
      err.code = 'FORBIDDEN_ROLLBACK_PATH';
      throw err;
    }
    let targetAbs;
    try {
      targetAbs = await assertSafePathWithinBase(targetBase || rootRealAbs, join(targetBase || rootRealAbs, rel));
    } catch (safeErr) {
      if (safeErr?.code === 'SYMLINK_FORBIDDEN') throw makeSymlinkError(`目标路径 "${rel}"`);
      throw safeErr;
    }
    try {
      const st = await lstat(targetAbs);
      if (st.isSymbolicLink()) throw makeSymlinkError(`目标路径 "${rel}"`);
    } catch (statErr) {
      if (statErr?.code !== 'ENOENT') throw statErr;
    }
  }
}

export async function runTxnCliCommand(rawArgs = [], { env = process.env } = {}) {
  const action = String(rawArgs[0] || '').trim().toLowerCase();
  if (!action || action === '--help' || action === '-h') {
    process.stdout.write(`用法（人类原生终端受控自救命令）：
  skill-family-studio txn list [--root <dir>] [--limit <n>] [--json]
  skill-family-studio txn rollback --root <dir> --txn <txnId> [--include-unattributed] [--json]
`);
    return { ok: true, help: true };
  }

  const bypassArg = rawArgs.slice(1).find(arg => /^--(?:skip|bypass|force|auto)[-_]?(?:review|approve|revert)/i.test(String(arg || '')));
  if (bypassArg) {
    const err = new Error(`服务端拒绝客户端免审/跳过审阅回退开关：${bypassArg}`);
    err.statusCode = 400;
    err.code = 'CLIENT_REVIEW_BYPASS_FORBIDDEN';
    throw err;
  }
  const { values } = parseArgs({
    args: rawArgs.slice(1),
    options: {
      root: { type: 'string', default: '.' },
      txn: { type: 'string' },
      limit: { type: 'string', default: '20' },
      'home-dir': { type: 'string' },
      'runtime-base-dir': { type: 'string' },
      'include-unattributed': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const rootReal = await realpath(resolve(values.root || '.'));
  const homeDir = values['home-dir'] || env?.HOME || undefined;
  const runtimeBaseDir = values['runtime-base-dir'] || env?.SKILL_FAMILY_STUDIO_RUNTIME_DIR || null;

  if (action === 'list') {
    const limit = Math.max(1, Math.min(100, Number(values.limit) || 20));
    const txns = await listTransactions({ rootReal, homeDir, runtimeBaseDir, limit });
    const out = { ok: true, rootReal, count: txns.length, txns };
    if (values.json) {
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    } else if (txns.length === 0) {
      process.stdout.write(`工作区 ${rootReal} 暂无仓外事务记录。\n`);
    } else {
      for (const tx of txns) {
        process.stdout.write(`${tx.txnId}  [${tx.status}${tx.timeoutKind ? `/${tx.timeoutKind}` : ''}]  ${tx.createdAt || ''}  变更 ${Array.isArray(tx.changes) ? tx.changes.length : 0} 项\n`);
      }
    }
    return out;
  }

  if (action === 'rollback') {
    const txnId = String(values.txn || '').trim();
    if (!txnId) {
      throw new Error('txn rollback 必须指定 --txn <txnId>。');
    }
    const uiRes = await readUiState({ workspaceRoot: rootReal, homeDir, runtimeBaseDir }).catch(() => null);
    if (uiRes?.state?.consumerLockMode === 'locked_consumer') {
      const out = { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '当前工作区处于 locked_consumer 只读锁定态，禁止执行 txn rollback。' };
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      process.exitCode = 2;
      return out;
    }

    const layout = resolveStudioRuntimeLayout(rootReal, { homeDir, runtimeBaseDir });
    const busyInfo = await detectLiveDaemonWriteLeaseBusy(layout);
    if (busyInfo.busy) {
      const out = {
        ok: false,
        code: 'WRITE_LEASE_BUSY',
        port: busyInfo.port,
        error: `检测到本机端口 ${busyInfo.port} 的 Studio 服务正持有该仓活跃写租约，请先中止运行中任务或停止服务后再回滚。`,
      };
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      process.exitCode = 2;
      return out;
    }

    const txnRecord = await readTransactionRecord({ rootReal, homeDir, runtimeBaseDir, txnId });
    if (!txnRecord) {
      const out = { ok: false, code: 'TXN_NOT_FOUND', error: `未找到事务记录：${txnId}` };
      process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
      process.exitCode = 2;
      return out;
    }
    await assertTxnRollbackPathsSafe(rootReal, txnRecord);

    const res = await discardTransactionAndCleanup({
      rootReal,
      activeRoot: rootReal,
      homeDir,
      runtimeBaseDir,
      txnId,
      includeUnattributed: Boolean(values['include-unattributed']),
    });
    if (!res.ok) {
      process.exitCode = 2;
    }
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    return res;
  }

  throw new Error(`未知 txn 子命令 "${action}"，仅支持 list 或 rollback。`);
}
