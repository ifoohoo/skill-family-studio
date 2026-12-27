// @requirement REQ-STUDIO-019
// @feature STU022
// @scenario S-027

import { defaultWriteLeaseManager } from '../execution-txn-manager.mjs';
import { resolveStudioRuntimeLayout } from '../runtime-store.mjs';
import { loadExecutionDriver, sanitizeSegment } from './environment.mjs';
import {
  forkSessionRecord,
  getSessionRecord,
  listSessionRecords,
  loadSessionFromDisk,
  normalizeColdReviewMetaForStore,
  saveSessionToDisk,
  withSessionLock,
} from './session-registry-store.mjs';
import {
  abortActiveRun,
  closeAllRunsAndPool,
  getRunSnapshotFromMap,
  steerActiveRun,
  subscribeRunStream,
} from './session-registry-stream.mjs';
import { prepareAndPersistTurnStart } from './session-registry-turn-prep.mjs';
import { executeManagedTurnRun } from './session-registry-turn-runner.mjs';

/**
 * 工作区级流式会话注册中心与 LRU 连接池协调器：
 * - 单工作区最多维护 4 个活跃长连接宿主会话（15 分钟空闲自动休眠回收）
 * - 每个流式运行维护最近 500 帧环形缓冲（支持 Last-Event-ID 断线重放）
 * - 支持进程树停机回收（abortRun）与基于任意轮次的无损原地分叉（forkSession）
 */
let registryBootSeq = 0;
function createDefaultBootId() {
  registryBootSeq += 1;
  return `${Date.now().toString(36).padStart(10, '0')}-${String(registryBootSeq).padStart(6, '0')}`;
}

export class WorkspaceSessionRegistry {
  #runs = new Map();
  #hostPool = new Map();
  #sessionInitChains = new Map();
  #sessionExecChains = new Map();
  #maxActivePerRoot;
  #idleTimeoutMs;
  #maxEventsPerRun;
  #heartbeatIntervalMs;
  #maxRunsRetained;
  #bootId;
  #driverLoader;
  #hasCustomDriverLoader;
  #onTransactionCommitted;
  #onTurnFinalized;

  constructor({
    maxActivePerRoot = 4,
    idleTimeoutMs = 15 * 60 * 1000,
    maxEventsPerRun = 500,
    heartbeatIntervalMs = 5000,
    maxRunsRetained = 120,
    bootId = null,
    driverLoader = null,
    onTransactionCommitted = null,
    onTurnFinalized = null,
  } = {}) {
    this.#maxActivePerRoot = Math.max(1, maxActivePerRoot);
    this.#idleTimeoutMs = Math.max(1000, idleTimeoutMs);
    this.#maxEventsPerRun = Math.max(50, maxEventsPerRun);
    this.#heartbeatIntervalMs = Math.max(20, heartbeatIntervalMs);
    this.#maxRunsRetained = Math.max(20, maxRunsRetained);
    this.#bootId = (typeof bootId === 'string' && bootId.trim()) ? bootId.trim() : createDefaultBootId();
    this.#hasCustomDriverLoader = typeof driverLoader === 'function';
    this.#driverLoader = this.#hasCustomDriverLoader ? driverLoader : loadExecutionDriver;
    this.#onTransactionCommitted = typeof onTransactionCommitted === 'function' ? onTransactionCommitted : null;
    this.#onTurnFinalized = typeof onTurnFinalized === 'function' ? onTurnFinalized : null;
  }

  get bootId() {
    return this.#bootId;
  }

  hasRunningTurn() {
    for (const run of this.#runs.values()) {
      if (run && run.status === 'running') return true;
    }
    return false;
  }

  getRunSnapshot(runId) {
    return getRunSnapshotFromMap(this.#runs, runId);
  }

  waitForRun(runId) {
    const run = this.#runs.get(String(runId ?? '').trim());
    if (!run) return null;
    if (run.status !== 'running' || !run.completionPromise) {
      return Promise.resolve(getRunSnapshotFromMap(this.#runs, run.runId));
    }
    return run.completionPromise.then(() => getRunSnapshotFromMap(this.#runs, run.runId));
  }

  getLatestRunForSession(sessionId, { rootDigest = null, repoId = null } = {}) {
    const cleanSid = sanitizeSegment(sessionId, '');
    if (!cleanSid) return null;
    let latest = null;
    for (const run of this.#runs.values()) {
      if (!run || run.sessionId !== cleanSid) continue;
      if (rootDigest && run.rootDigest && run.rootDigest !== rootDigest) continue;
      if (repoId && run.repoId && run.repoId !== repoId) continue;
      latest = run;
    }
    return latest ? getRunSnapshotFromMap(this.#runs, latest.runId) : null;
  }

  async getSession({ workspaceRoot = '.', homeDir = null, runtimeBaseDir = null, sessionId }) {
    return getSessionRecord({ workspaceRoot, homeDir, runtimeBaseDir, sessionId });
  }

  /**
   * 列出当前工作区的 Studio 可续聊 Session（供左栏主列表与条目详情双视图同源查询，支持按 anchorUid / role / sliceTrack 过滤）。
   */
  async listSessions({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    anchorUid = null,
    role = null,
    sliceTrack = null,
  } = {}) {
    return listSessionRecords({ workspaceRoot, homeDir, runtimeBaseDir, anchorUid, role, sliceTrack });
  }

  /**
   * 发起流式协作会话轮次（L3 唯一 Session 入口，严格执行：每会话单飞互斥、换宿主带摘要分叉、确定性图谱注入与 L1->L2->L3->L4 回流）。
   */
  async sendTurn(options = {}) {
    const { run, scrubWithWorktree, emitFrame, meta } = await prepareAndPersistTurnStart({
      runs: this.#runs,
      sessionInitChains: this.#sessionInitChains,
      maxEventsPerRun: this.#maxEventsPerRun,
      maxRunsRetained: this.#maxRunsRetained,
      bootId: this.#bootId,
      driverLoader: this.#driverLoader,
      hasCustomDriverLoader: this.#hasCustomDriverLoader,
      defaultOnTxnCommitted: this.#onTransactionCommitted,
      defaultOnTurnFinalized: this.#onTurnFinalized,
      options,
    });

    // 冷读 review 会话首轮一次性不可变冻结服务端磁盘独立计算的 targetSnapshots；后续轮次与客户端均禁止覆盖。
    if (options?.coldReviewMeta && meta.turnIndex === 0) {
      const incomingMeta = normalizeColdReviewMetaForStore(options.coldReviewMeta);
      if (incomingMeta) {
        await withSessionLock(
          this.#sessionInitChains,
          `${meta.layout.rootDigest}:${meta.safeSessionId}`,
          async () => {
            const loaded = await loadSessionFromDisk(meta.layout, meta.safeSessionId, meta.resolvedHostId, {
              homeDir: meta.homeDir,
              runtimeBaseDir: meta.runtimeBaseDir,
            });
            const existingMeta = loaded.session?.coldReviewMeta;
            if (existingMeta && Array.isArray(existingMeta.targetSnapshots) && existingMeta.targetSnapshots.length > 0) {
              meta.persistedSession = loaded.session;
              return;
            }
            loaded.session.coldReviewMeta = incomingMeta;
            meta.persistedSession = await saveSessionToDisk(meta.layout, loaded.session);
          },
        );
      }
    }

    run.completionPromise = new Promise(resolveRun => {
      setImmediate(() => {
        executeManagedTurnRun({
          run,
          scrubWithWorktree,
          emitFrame,
          meta,
          sessionExecChains: this.#sessionExecChains,
          hostPool: this.#hostPool,
          idleTimeoutMs: this.#idleTimeoutMs,
          maxActivePerRoot: this.#maxActivePerRoot,
        }).finally(resolveRun);
      });
    });
    this.#runs.set(meta.runId, run);

    return {
      ok: true,
      sessionId: meta.safeSessionId,
      ...(meta.forkedByHostSwitch
        ? {
            forkedFromSessionId: meta.forkedFromSessionId,
            forkedByHostSwitch: true,
            forkStrategy: meta.forkStrategyOut,
          }
        : {}),
      runId: meta.runId,
      turnIndex: meta.turnIndex,
      hostId: meta.resolvedHostId,
      hostResolvedFrom: meta.hostResolvedFrom || 'auto',
      preferredHostId: meta.preferredHostId || meta.resolvedHostId,
      preferredHostUnavailable: Boolean(meta.preferredHostUnavailable),
      role: meta.persistedSession.role,
      sliceTrack: meta.persistedSession.sliceTrack,
      anchor: meta.effectiveAnchor,
      track: meta.track,
      dispatchTier: meta.effectiveDispatchTier,
      toolProfile: meta.effectiveToolProfile,
      draftSliceId: meta.resolvedDraftSliceId,
      ...(meta.cleanParentTxnId ? { parentTxnId: meta.cleanParentTxnId } : {}),
      graphContextInjected: Boolean(meta.graphContextSummary),
      streamUrl: `/api/studio/explore/stream?sessionId=${encodeURIComponent(meta.safeSessionId)}&runId=${encodeURIComponent(meta.runId)}`,
    };
  }

  /**
   * 权限中断续跑（L1 permission_denied -> L4 授权并续跑，携带 parentTxnId 派生新 Turn/Txn）。
   */
  async authorizeContinue({
    workspaceRoot = '.',
    homeDir = null,
    runtimeBaseDir = null,
    sessionId,
    turnId = null,
    parentTxnId = null,
    toolProfile = 'code_and_test',
    message = '已获用户授权，请继续完成前序被拦截的执行步骤。',
    hostId = 'auto',
    role = null,
    sliceTrack = null,
    anchor = null,
    reviewTargets = [],
    activeDraftOverlayDir = null,
    draftSliceId = null,
    readOnlySourceFiles = [],
    leaseManager = defaultWriteLeaseManager,
    extraSecrets = [],
    onTransactionCommitted = null,
    onTurnFinalized = null,
    mockRunner = null,
  } = {}) {
    const safeSid = sanitizeSegment(sessionId, '');
    if (!safeSid) {
      throw Object.assign(new Error('权限中断续跑需要有效的 sessionId。'), { statusCode: 400 });
    }
    const allowedProfile = toolProfile === 'doc_edit' ? 'doc_edit' : 'code_and_test';

    const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
    const loaded = await loadSessionFromDisk(layout, safeSid, 'claude-code', { homeDir, runtimeBaseDir });
    if (loaded.exists && loaded.session) {
      const doc = loaded.session;
      const explicitTurnId = turnId !== null && turnId !== undefined ? String(turnId).trim() : '';
      const matchesTurn = (entry, wanted) => {
        if (!entry || !wanted) return false;
        if (entry.turnId !== undefined && entry.turnId !== null && String(entry.turnId) === wanted) return true;
        if (entry.runId !== undefined && entry.runId !== null && String(entry.runId) === wanted) return true;
        if (entry.id !== undefined && entry.id !== null && String(entry.id) === wanted) return true;
        if (entry.turnIndex !== undefined && entry.turnIndex !== null && String(entry.turnIndex) === wanted) return true;
        return false;
      };

      const turns = Array.isArray(doc.turns) ? doc.turns : [];
      const messages = Array.isArray(doc.messages) ? doc.messages : [];
      let targetTurnIdx = -1;
      if (explicitTurnId) {
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          if (matchesTurn(turns[i], explicitTurnId)) {
            targetTurnIdx = i;
            break;
          }
        }
      } else {
        for (let i = turns.length - 1; i >= 0; i -= 1) {
          if (turns[i]?.stopReason === 'permission_denied') {
            targetTurnIdx = i;
            break;
          }
        }
      }

      const authorizedAt = new Date().toISOString();
      let mutated = false;
      let matchedTurn = null;

      if (targetTurnIdx >= 0) {
        const origTurn = turns[targetTurnIdx];
        if (origTurn && origTurn.stopReason !== 'authorized_continued') {
          matchedTurn = origTurn;
          doc.turns[targetTurnIdx] = {
            ...origTurn,
            stopReason: 'authorized_continued',
            previousStopReason: 'permission_denied',
            authorizedAt,
          };
          mutated = true;
        }
      }

      let matchedMsgCount = 0;
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const msg = messages[i];
        if (!msg || typeof msg !== 'object') continue;
        const isTargetMsg = matchedTurn
          ? (
              msg.role === 'assistant'
              && (
                (matchedTurn.runId && msg.runId === matchedTurn.runId)
                || (matchedTurn.turnId && msg.turnId === matchedTurn.turnId)
                || (matchedTurn.turnIndex !== undefined && matchedTurn.turnIndex !== null && msg.turnIndex === matchedTurn.turnIndex)
                || (explicitTurnId && matchesTurn(msg, explicitTurnId))
              )
            )
          : (
              explicitTurnId
                ? (msg.role === 'assistant' && matchesTurn(msg, explicitTurnId))
                : (msg.stopReason === 'permission_denied')
            );
        if (isTargetMsg) {
          if (msg.stopReason !== 'authorized_continued') {
            doc.messages[i] = {
              ...msg,
              stopReason: 'authorized_continued',
              previousStopReason: 'permission_denied',
              authorizedAt,
            };
            mutated = true;
          }
          matchedMsgCount += 1;
          if (!matchedTurn && !explicitTurnId) break;
        }
      }

      if (matchedTurn && matchedMsgCount === 0) {
        for (let i = messages.length - 1; i >= 0; i -= 1) {
          if (messages[i]?.stopReason === 'permission_denied') {
            doc.messages[i] = {
              ...messages[i],
              stopReason: 'authorized_continued',
              previousStopReason: 'permission_denied',
              authorizedAt,
            };
            mutated = true;
            break;
          }
        }
      }

      if (mutated) {
        await saveSessionToDisk(layout, doc);
      }
    }

    return await this.sendTurn({
      workspaceRoot,
      homeDir,
      runtimeBaseDir,
      sessionId: safeSid,
      hostId,
      role,
      sliceTrack,
      anchor,
      message,
      dispatchTier: 'exec',
      toolProfile: allowedProfile,
      parentTxnId: parentTxnId ? String(parentTxnId).trim() : null,
      reviewTargets,
      activeDraftOverlayDir,
      draftSliceId,
      readOnlySourceFiles,
      leaseManager,
      extraSecrets,
      onTransactionCommitted,
      onTurnFinalized,
      mockRunner,
    });
  }

  /**
   * 订阅 SSE 7 类标准化流事件并支持 Last-Event-ID 环形缓存断线重放。
   */
  subscribeStream({ sessionId = null, runId, req = null, res, lastEventId = null } = {}) {
    return subscribeRunStream(this.#runs, {
      sessionId,
      runId,
      req,
      res,
      lastEventId,
      heartbeatIntervalMs: this.#heartbeatIntervalMs,
      bootId: this.#bootId,
    });
  }

  /**
   * 运行中实时纠偏（转发给当前活跃宿主流式会话）。
   */
  async steerRun({ sessionId, runId = null, message = '' } = {}) {
    return steerActiveRun(this.#runs, { sessionId, runId, message });
  }

  /**
   * 立即停机回收整棵进程树（POSIX -pid / Win32 taskkill）并核实进程组静默。
   */
  async abortRun({ sessionId, runId = null, streamSeq = null, dialogueEpoch = null, clientStreamSeq = null, clientDialogueEpoch = null } = {}) {
    return abortActiveRun({
      runs: this.#runs,
      hostPool: this.#hostPool,
      driverLoader: this.#driverLoader,
      sessionId,
      runId,
      streamSeq: streamSeq ?? clientStreamSeq ?? null,
      dialogueEpoch: dialogueEpoch ?? clientDialogueEpoch ?? null,
    });
  }

  /**
   * 从任意已落地历史轮次原地无损分叉新会话（父历史 100% 不可变）。
   */
  async forkSession(options = {}) {
    return forkSessionRecord({
      runs: this.#runs,
      ...options,
    });
  }

  async closeAll() {
    return closeAllRunsAndPool({
      runs: this.#runs,
      hostPool: this.#hostPool,
    });
  }
}
