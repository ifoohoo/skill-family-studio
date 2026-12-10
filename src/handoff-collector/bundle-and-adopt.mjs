// @requirement REQ-STUDIO-017
// @feature STU020
// @scenario S-025
// 接力包采集编排（collectHandoffBundle）与接管为可续聊会话（adoptHandoffToSession）

import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  normalizeSliceId,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  collectAntigravityContext,
  collectClaudeCodeContext,
  collectCodexContext,
  collectKimiCodeContext,
  collectQoderContext,
} from './file-host-collectors.mjs';
import {
  HANDOFF_BUNDLE_SCHEMA_VERSION,
  HANDOFF_OPEN_MODES,
  normalizeHandoffHostId,
} from './shared.mjs';
import { collectWorkbuddyContext } from './workbuddy-collector.mjs';
import {
  buildDeliveryAnchorsCard,
  buildPrimaryVsDraftCard,
  buildRedlineLocksAndTasks,
  buildSheetHealthCard,
  scanWorkspaceFilesReadOnly,
} from './workspace-cards.mjs';

async function loadDriverCapabilities() {
  try {
    const localPath = fileURLToPath(new URL('../../../execution-driver/src/index.mjs', import.meta.url));
    if (existsSync(localPath)) {
      const localMod = await import(pathToFileURL(localPath).href);
      if (typeof localMod?.getHostCapability === 'function') return localMod;
    }
  } catch {}
  try {
    const pkg = await import('skill-family-execution-driver');
    if (typeof pkg?.getHostCapability === 'function') return pkg;
  } catch {}
  return null;
}

const _driverCaps = await loadDriverCapabilities();
function getHostCapability(hostId) {
  if (typeof _driverCaps?.getHostCapability === 'function') {
    return _driverCaps.getHostCapability(hostId);
  }
  const key = String(hostId ?? '').trim().toLowerCase();
  const fallback = {
    'claude-code': { hostId: 'claude-code', drivable: true, nativeFork: 'tip_only' },
    claude: { hostId: 'claude-code', drivable: true, nativeFork: 'tip_only' },
    codex: { hostId: 'codex', drivable: true, nativeFork: 'tip_only' },
    'kimi-code': { hostId: 'kimi-code', drivable: true, nativeFork: 'tip_only' },
    kimi: { hostId: 'kimi-code', drivable: true, nativeFork: 'tip_only' },
    'deepseek-harness': { hostId: 'deepseek-harness', drivable: true, nativeFork: 'none' },
    dsh: { hostId: 'deepseek-harness', drivable: true, nativeFork: 'none' },
    antigravity: { hostId: 'antigravity', drivable: false, nativeFork: 'none' },
    workbuddy: { hostId: 'workbuddy', drivable: false, nativeFork: 'none' },
    qoder: { hostId: 'qoder', drivable: false, nativeFork: 'none' },
  };
  return fallback[key] || null;
}

/**
 * 采集跨六大宿主的只读上下文、组装四卡核对台 handoff-bundle@1 并原子写入仓外运行态目录（工作区零写入）。
 */
export async function collectHandoffBundle({
  workspaceRoot = '.',
  fromHost = 'auto',
  openMode = 'browser',
  sessionId = null,
  homeDir = homedir(),
  runtimeBaseDir = null,
  workbuddyDbPath = null,
} = {}) {
  const normalizedRequestedHost = normalizeHandoffHostId(fromHost, { allowAuto: true });
  const normalizedOpenMode = HANDOFF_OPEN_MODES.includes(String(openMode || 'browser').toLowerCase())
    ? String(openMode || 'browser').toLowerCase()
    : 'browser';

  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);
  const rootReal = layout.rootReal;
  const resolvedHome = resolve(String(homeDir || homedir()));

  const collectors = {
    antigravity: () => collectAntigravityContext({ rootReal, homeDir: resolvedHome, sessionId }),
    'claude-code': () => collectClaudeCodeContext({ rootReal, homeDir: resolvedHome, sessionId }),
    codex: () => collectCodexContext({ rootReal, homeDir: resolvedHome, sessionId }),
    workbuddy: () => collectWorkbuddyContext({ rootReal, homeDir: resolvedHome, sessionId, workbuddyDbPath }),
    qoder: () => collectQoderContext({ rootReal, homeDir: resolvedHome, sessionId }),
    'kimi-code': () => collectKimiCodeContext({ rootReal, homeDir: resolvedHome, sessionId }),
  };

  let collected;
  let sourceHost;

  if (normalizedRequestedHost !== 'auto') {
    sourceHost = normalizedRequestedHost;
    collected = await collectors[sourceHost]();
  } else if (workbuddyDbPath) {
    sourceHost = 'workbuddy';
    collected = await collectors.workbuddy();
  } else {
    const order = ['workbuddy', 'antigravity', 'claude-code', 'codex', 'kimi-code', 'qoder'];
    let picked = null;
    for (const candidateHost of order) {
      try {
        const res = await collectors[candidateHost]();
        if (res.available && (res.sourceSessionId || res.deliverables.length > 0 || res.scriptsReferenced.length > 0)) {
          picked = res;
          break;
        }
        if (!picked && res.available) {
          picked = res;
        }
      } catch {
        // auto 模式下单宿主异常降级跳过，绝不阻断其余宿主采集
      }
    }
    collected = picked || {
      hostId: 'antigravity',
      available: false,
      sourceSessionId: sessionId || null,
      summary: '',
      userGoals: [],
      scriptsReferenced: [],
      deliverables: [],
      redlines: [],
      planItems: [],
    };
    sourceHost = collected.hostId;
  }

  const wsScan = await scanWorkspaceFilesReadOnly(rootReal);
  const [primaryVsDraftCard, sheetHealthAndSurrogateCard, { redlineLocksCard, tasksSeed }] = await Promise.all([
    buildPrimaryVsDraftCard(wsScan.scripts, collected.scriptsReferenced),
    buildSheetHealthCard(wsScan.workbooks),
    buildRedlineLocksAndTasks({ rootReal, markdownPlans: wsScan.markdownPlans, collected }),
  ]);

  const deliveryAnchorsCard = buildDeliveryAnchorsCard(
    wsScan.deliverables,
    collected.deliverables,
    rootReal,
  );

  const handoffId = `hoff-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();

  const bundle = {
    schemaVersion: HANDOFF_BUNDLE_SCHEMA_VERSION,
    handoffId,
    rootDigest: layout.rootDigest,
    workspaceName: basename(rootReal),
    sourceHost,
    handoffStatus: 'pending_intake',
    sourceSessionId: collected.sourceSessionId ?? null,
    openMode: normalizedOpenMode,
    createdAt: nowIso,
    updatedAt: nowIso,
    hostProbe: {
      available: Boolean(collected.available),
      summary: collected.summary || '',
      userGoals: collected.userGoals || [],
      ...(typeof collected.artifactIndexCount === 'number' ? { artifactIndexCount: collected.artifactIndexCount } : {}),
    },
    reconciliationCards: {
      primaryVsDraftCard,
      sheetHealthAndSurrogateCard,
      deliveryAnchorsCard,
      redlineLocksCard,
    },
    tasksSeed,
  };

  const handoffsDir = join(layout.runtimeDir, 'handoffs');
  await assertSafePathWithinBase(layout.safeBaseBoundary, handoffsDir);
  await mkdir(handoffsDir, { recursive: true });
  const bundleFilePath = join(handoffsDir, `${handoffId}.json`);
  await writeAtomicWithFsync(bundleFilePath, `${JSON.stringify(bundle, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
    mode: 0o644,
  });

  return {
    bundle,
    bundleFilePath,
    layout,
  };
}

function buildHandoffSeedCheckpoint(bundle, extraSecrets = []) {
  const mask = val => maskSensitiveLiterals(String(val ?? ''), { extraSecrets });
  const cards = bundle?.reconciliationCards || {};
  const lines = [
    `[外部会话接管摘要 | 来源宿主：${bundle?.sourceHost || 'unknown'} | handoffId：${bundle?.handoffId || 'inline'}]`,
  ];
  if (bundle?.hostProbe?.summary) {
    lines.push(`背景摘要：${mask(bundle.hostProbe.summary).slice(0, 400)}`);
  }
  const goals = Array.isArray(bundle?.hostProbe?.userGoals) ? bundle.hostProbe.userGoals.slice(0, 5) : [];
  if (goals.length > 0) {
    lines.push(`核心目标：${goals.map(g => mask(g).slice(0, 140)).join('；')}`);
  }
  const scripts = Array.isArray(cards.primaryVsDraftCard?.primaryScripts)
    ? cards.primaryVsDraftCard.primaryScripts.slice(0, 8)
    : (Array.isArray(cards.primaryVsDraftCard?.items) ? cards.primaryVsDraftCard.items.slice(0, 8) : []);
  if (scripts.length > 0) {
    const names = scripts.map(s => (typeof s === 'string' ? s : (s?.relPath || s?.path || s?.name || ''))).filter(Boolean);
    if (names.length > 0) lines.push(`MVP 脚本：${names.join(', ')}`);
  }
  const workbooks = Array.isArray(cards.sheetHealthAndSurrogateCard?.workbooks)
    ? cards.sheetHealthAndSurrogateCard.workbooks.slice(0, 6)
    : [];
  if (workbooks.length > 0) {
    const names = workbooks.map(w => (typeof w === 'string' ? w : (w?.relPath || w?.name || ''))).filter(Boolean);
    if (names.length > 0) lines.push(`样例表与数据：${names.join(', ')}`);
  }
  const deliverables = Array.isArray(cards.deliveryAnchorsCard?.deliverables)
    ? cards.deliveryAnchorsCard.deliverables.slice(0, 6)
    : (Array.isArray(cards.deliveryAnchorsCard?.items) ? cards.deliveryAnchorsCard.items.slice(0, 6) : []);
  if (deliverables.length > 0) {
    const names = deliverables.map(d => (typeof d === 'string' ? d : (d?.relPath || d?.path || d?.name || ''))).filter(Boolean);
    if (names.length > 0) lines.push(`交付锚点：${names.join(', ')}`);
  }
  const redlines = Array.isArray(cards.redlineLocksCard?.redlines)
    ? cards.redlineLocksCard.redlines.slice(0, 6)
    : (Array.isArray(cards.redlineLocksCard?.items) ? cards.redlineLocksCard.items.slice(0, 6) : []);
  if (redlines.length > 0) {
    const rText = redlines.map(r => mask(typeof r === 'string' ? r : (r?.rule || r?.text || r?.summary || '')).slice(0, 120)).filter(Boolean);
    if (rText.length > 0) lines.push(`已锁红线与结论：${rText.join('；')}`);
  }
  return `${lines.join('\n')}\n\n`;
}

/**
 * L3 handoff 接管为可续聊 Studio Session：
 * - 若来源宿主属于可驱动 CLI 且支持尖端原生分叉（nativeFork === 'tip_only'）、具备 sourceSessionId、
 *   处于同一规范目录（rootDigest 一致）且未切换目标宿主，则采用 native_tip_fork；
 * - 其余情形（非可驱动 IDE 如 antigravity/workbuddy/qoder、DSH 或跨目录/换宿主）生成带 MVP 脚本/样本/结论摘要的可续聊种子 Session。
 */
export async function adoptHandoffToSession({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  handoffId = null,
  bundle = null,
  targetHostId = null,
  title = null,
  role = 'primary',
  anchor = null,
  sliceTrack = null,
  extraSecrets = [],
} = {}) {
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot, homeDir, runtimeBaseDir });
  await ensureStudioRuntimeDirs(layout);

  let loadedBundle = bundle && typeof bundle === 'object' ? bundle : null;
  let bundleFilePath = null;
  if (!loadedBundle && handoffId) {
    const safeHandoffId = normalizeSliceId(handoffId);
    bundleFilePath = await assertSafePathWithinBase(
      layout.safeBaseBoundary,
      join(layout.handoffsDir, `${safeHandoffId}.json`),
    );
    const st = await lstat(bundleFilePath).catch(() => null);
    if (!st || !st.isFile() || st.isSymbolicLink()) {
      throw Object.assign(new Error(`未找到指定的 handoff 包：${safeHandoffId}`), {
        statusCode: 404,
        code: 'HANDOFF_NOT_FOUND',
      });
    }
    loadedBundle = JSON.parse(await readFile(bundleFilePath, 'utf8'));
  }
  if (!loadedBundle) {
    throw Object.assign(new Error('adoptHandoffToSession 需要提供 handoffId 或 bundle 对象。'), {
      statusCode: 400,
      code: 'INVALID_HANDOFF_INPUT',
    });
  }

  const sourceHostCap = getHostCapability(loadedBundle.sourceHost);
  const requestedTargetCap = targetHostId ? getHostCapability(targetHostId) : null;
  if (targetHostId && (!requestedTargetCap || !requestedTargetCap.drivable)) {
    throw Object.assign(
      new Error(`目标接管宿主 "${String(targetHostId)}" 不是可驱动 CLI 宿主。`),
      { statusCode: 400, code: 'UNSUPPORTED_ADOPT_HOST' },
    );
  }

  const sameCanonicalDir = !loadedBundle.rootDigest || loadedBundle.rootDigest === layout.rootDigest;
  const sameHost = !requestedTargetCap || (sourceHostCap && requestedTargetCap.hostId === sourceHostCap.hostId);
  const canNativeTipFork = Boolean(
    sourceHostCap
    && sourceHostCap.drivable
    && sourceHostCap.nativeFork === 'tip_only'
    && loadedBundle.sourceSessionId
    && sameCanonicalDir
    && sameHost,
  );

  const resolvedHostId = requestedTargetCap
    ? requestedTargetCap.hostId
    : (sourceHostCap?.drivable ? sourceHostCap.hostId : 'claude-code');
  const adoptionMode = canNativeTipFork ? 'native_tip_fork' : 'seed_session';
  const checkpointPrefix = canNativeTipFork ? '' : buildHandoffSeedCheckpoint(loadedBundle, extraSecrets);

  const nowIso = new Date().toISOString();
  const sessionId = `hoff-sess-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  const safeRole = ['primary', 'review', 'explore'].includes(role) ? role : 'primary';
  const sessionTitle = maskSensitiveLiterals(
    String(title || loadedBundle.workspaceName || `接管会话 (${loadedBundle.sourceHost || 'external'})`).trim().slice(0, 120),
    { extraSecrets },
  );

  const sessionDoc = {
    schemaVersion: 2,
    sessionId,
    rootDigest: layout.rootDigest,
    storageRoot: layout.rootReal,
    hostId: resolvedHostId,
    hostBound: true,
    hostSessionId: null,
    role: safeRole,
    sliceTrack: sliceTrack ? String(sliceTrack) : null,
    anchor: anchor && typeof anchor === 'object' && anchor.uid
      ? { kind: String(anchor.kind || 'stage'), uid: String(anchor.uid) }
      : null,
    parentSessionId: null,
    forkedFromSessionId: null,
    forkedAtTurnIndex: null,
    pendingForkFromHostSessionId: canNativeTipFork ? String(loadedBundle.sourceSessionId) : null,
    checkpointPrefix,
    adoptionMode,
    handoffSource: {
      handoffId: loadedBundle.handoffId || null,
      sourceHost: loadedBundle.sourceHost || null,
      sourceSessionId: loadedBundle.sourceSessionId || null,
      sameCanonicalDir,
      adoptedAt: nowIso,
    },
    title: sessionTitle,
    turns: [],
    messages: [],
    clarifyTreeDraft: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const sessionFilePath = await assertSafePathWithinBase(
    layout.safeBaseBoundary,
    join(layout.sessionsDir, `${sessionId}.json`),
  );
  await writeAtomicWithFsync(sessionFilePath, `${JSON.stringify(sessionDoc, null, 2)}\n`, {
    baseDir: layout.safeBaseBoundary,
  });

  if (bundleFilePath) {
    const updatedBundle = {
      ...loadedBundle,
      handoffStatus: 'incorporated',
      adoptedSessionId: sessionId,
      adoptionMode,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(bundleFilePath, `${JSON.stringify(updatedBundle, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });
  }

  return {
    ok: true,
    sessionId,
    hostId: resolvedHostId,
    adoptionMode,
    canNativeTipFork,
    session: sessionDoc,
    sessionFilePath,
  };
}
