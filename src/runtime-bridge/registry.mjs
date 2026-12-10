// @feature STU003
// 运行态监控源注册表读写合并与隔离沙箱演练

import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  acquireFilesystemLock,
  appendEvent,
  closeStateStore,
  openStateStore,
  releaseFilesystemLock,
  resolveContained,
  superviseProcess,
  writeFileAtomic,
  writeSnapshot,
} from 'skill-family-harness-node';
import {
  assertSafePathWithinBase,
  ensureStudioRuntimeDirs,
  resolveStudioRuntimeLayout,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import {
  FORBIDDEN_KEYS,
  FOUNDATION_RUNTIME_REGISTRY_PATH,
  LEGACY_RUNTIME_REGISTRY_PATH,
  STUDIO_RUNTIME_REGISTRY_PATH,
  resolveRuntimeTargetPath,
  safeJson,
  safeLstat,
} from './shared.mjs';

function formatRuntimeRegistryDisplayPath(rootDigest) {
  return [String.fromCharCode(126), `.skill-family-studio/runtime/${rootDigest}/runtime-registry.json`].join('/');
}

async function readDirectMonitorRegistry(base, candPath, { allowedRoots = [] } = {}) {
  const abs = isAbsolute(candPath)
    ? resolveRuntimeTargetPath(base, candPath, { allowedRoots, strict: true })
    : await resolveContained(base, candPath);
  const st = await safeLstat(abs);
  if (!st?.isFile() || st.isSymbolicLink()) return { schemaVersion: 1, updatedAt: null, targets: [] };
  const parsed = await safeJson(abs);
  return {
    schemaVersion: 1,
    updatedAt: parsed.value?.updatedAt ?? null,
    targets: Array.isArray(parsed.value?.targets) ? parsed.value.targets : [],
  };
}

export async function loadMonitorRegistry(
  root = '.',
  registryPath = undefined,
  { allowedRoots = [], homeDir = null, runtimeBaseDir = null } = {},
) {
  const base = resolve(root);
  const useExplicit = Boolean(registryPath && registryPath !== STUDIO_RUNTIME_REGISTRY_PATH);
  if (useExplicit) {
    return readDirectMonitorRegistry(base, registryPath, { allowedRoots });
  }
  try {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot: base, homeDir, runtimeBaseDir });
    await assertSafePathWithinBase(layout.safeBaseBoundary, layout.runtimeRegistryFile);
    const st = await safeLstat(layout.runtimeRegistryFile);
    if (st?.isFile() && !st.isSymbolicLink()) {
      const parsed = await safeJson(layout.runtimeRegistryFile);
      return {
        schemaVersion: 1,
        updatedAt: parsed.value?.updatedAt ?? null,
        targets: Array.isArray(parsed.value?.targets) ? parsed.value.targets : [],
      };
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return { schemaVersion: 1, updatedAt: null, targets: [] };
}

export async function loadMergedMonitorTargets(
  root = '.',
  { registryPath = undefined, allowedRoots = [], homeDir = null, runtimeBaseDir = null } = {},
) {
  const base = resolve(root);
  const useExplicit = Boolean(registryPath && registryPath !== STUDIO_RUNTIME_REGISTRY_PATH);
  const merged = [];
  const seenIds = new Set();

  if (useExplicit) {
    try {
      const primaryReg = await readDirectMonitorRegistry(base, registryPath, { allowedRoots });
      const isUserReg = registryPath !== FOUNDATION_RUNTIME_REGISTRY_PATH && registryPath !== LEGACY_RUNTIME_REGISTRY_PATH;
      for (const t of primaryReg.targets ?? []) {
        if (!t?.id || seenIds.has(t.id)) continue;
        seenIds.add(t.id);
        merged.push({ ...t, ...(isUserReg ? { isUserRegistered: true } : {}) });
      }
    } catch {}
  } else {
    try {
      const outReg = await loadMonitorRegistry(base, undefined, { allowedRoots, homeDir, runtimeBaseDir });
      for (const t of outReg.targets ?? []) {
        if (!t?.id || seenIds.has(t.id)) continue;
        seenIds.add(t.id);
        merged.push({ ...t, isUserRegistered: true });
      }
    } catch {}
  }

  const candidatePaths = [...new Set([
    STUDIO_RUNTIME_REGISTRY_PATH,
    FOUNDATION_RUNTIME_REGISTRY_PATH,
    LEGACY_RUNTIME_REGISTRY_PATH,
  ])];
  for (const cand of candidatePaths) {
    if (useExplicit && cand === registryPath) continue;
    try {
      const reg = await readDirectMonitorRegistry(base, cand, { allowedRoots });
      const isUserReg = cand !== FOUNDATION_RUNTIME_REGISTRY_PATH && cand !== LEGACY_RUNTIME_REGISTRY_PATH;
      for (const t of reg.targets ?? []) {
        if (!t?.id || seenIds.has(t.id)) continue;
        seenIds.add(t.id);
        merged.push({ ...t, ...(isUserReg ? { isUserRegistered: true } : {}) });
      }
    } catch {}
  }
  return merged;
}

export async function registerMonitorTarget(
  root = '.',
  input = {},
  registryPath = undefined,
  { allowedRoots = [], homeDir = null, runtimeBaseDir = null } = {},
) {
  const base = resolve(root);
  const useExplicit = Boolean(registryPath && registryPath !== STUDIO_RUNTIME_REGISTRY_PATH);
  const id = String(input.id ?? '').trim();
  if (!id || FORBIDDEN_KEYS.has(id) || !/^[A-Za-z0-9_.:-]+$/.test(id)) {
    throw Object.assign(new Error('监控目标 id 须为合法字符且不得使用保留原型属性名。'), { statusCode: 400 });
  }
  const title = String(input.title ?? id).trim().slice(0, 160);
  const rawStateDir = input.stateDir ? String(input.stateDir).trim() : '';
  const rawPlanPath = input.planPath ? String(input.planPath).trim() : '';
  const rawRunsDir = input.runsDir ? String(input.runsDir).trim() : '';
  const lockPaths = Array.isArray(input.lockPaths)
    ? input.lockPaths.map(p => String(p).trim()).filter(Boolean)
    : (typeof input.lockPaths === 'string'
      ? input.lockPaths.split(',').map(p => p.trim()).filter(Boolean)
      : []);

  for (const c of [rawStateDir, rawPlanPath, rawRunsDir, ...lockPaths]) {
    if (c) resolveRuntimeTargetPath(base, c, { allowedRoots, strict: true });
  }

  const current = await loadMonitorRegistry(base, registryPath, { allowedRoots, homeDir, runtimeBaseDir });
  const now = new Date().toISOString();
  const entry = {
    id,
    title,
    badge: String(input.badge ?? '已注册任务').trim().slice(0, 40),
    ...(rawStateDir ? { stateDir: rawStateDir } : {}),
    ...(rawPlanPath ? { planPath: rawPlanPath } : {}),
    ...(rawRunsDir ? { runsDir: rawRunsDir } : {}),
    ...(lockPaths.length ? { lockPaths } : {}),
    isUserRegistered: true,
    registeredAt: now,
  };
  const idx = current.targets.findIndex(t => t.id === id);
  if (idx >= 0) current.targets[idx] = { ...entry, registeredAt: current.targets[idx].registeredAt ?? now, updatedAt: now };
  else current.targets.unshift(entry);

  const payload = { schemaVersion: 1, updatedAt: now, targets: current.targets };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  let storagePath;
  if (!useExplicit) {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot: base, homeDir, runtimeBaseDir });
    await ensureStudioRuntimeDirs(layout);
    await writeAtomicWithFsync(layout.runtimeRegistryFile, serialized, { baseDir: layout.safeBaseBoundary });
    storagePath = formatRuntimeRegistryDisplayPath(layout.rootDigest);
  } else if (isAbsolute(registryPath)) {
    const safeRegAbs = resolveRuntimeTargetPath(base, registryPath, { allowedRoots, strict: true });
    await mkdir(dirname(safeRegAbs), { recursive: true });
    await writeAtomicWithFsync(safeRegAbs, serialized, { baseDir: dirname(safeRegAbs) });
    storagePath = safeRegAbs;
  } else {
    const absReg = await resolveContained(base, registryPath);
    await mkdir(dirname(absReg), { recursive: true });
    await writeFileAtomic(base, registryPath, serialized);
    storagePath = registryPath;
  }
  return { entry, registry: payload, storagePath };
}

export async function removeMonitorTarget(
  root = '.',
  inputOrId = '',
  registryPath = undefined,
  { allowedRoots = [], homeDir = null, runtimeBaseDir = null } = {},
) {
  const base = resolve(root);
  const useExplicit = Boolean(registryPath && registryPath !== STUDIO_RUNTIME_REGISTRY_PATH);
  const rawId = typeof inputOrId === 'string' ? inputOrId : inputOrId?.id;
  const id = String(rawId ?? '').trim();
  if (!id || FORBIDDEN_KEYS.has(id) || !/^[A-Za-z0-9_.:-]+$/.test(id)) {
    throw Object.assign(new Error('监控目标 id 须为合法字符且不得使用保留原型属性名。'), { statusCode: 400 });
  }
  const current = await loadMonitorRegistry(base, registryPath, { allowedRoots, homeDir, runtimeBaseDir });
  const idx = current.targets.findIndex(t => t.id === id);
  if (idx < 0) {
    throw Object.assign(new Error(`未在自定义挂载清单找到运行源：${id}（仅支持移除用户手动挂载的运行源）`), { statusCode: 404 });
  }
  const remaining = current.targets.filter(t => t.id !== id);
  const now = new Date().toISOString();
  const payload = { schemaVersion: 1, updatedAt: now, targets: remaining };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  if (!useExplicit) {
    const layout = await resolveStudioRuntimeLayout({ workspaceRoot: base, homeDir, runtimeBaseDir });
    await ensureStudioRuntimeDirs(layout);
    await writeAtomicWithFsync(layout.runtimeRegistryFile, serialized, { baseDir: layout.safeBaseBoundary });
  } else if (isAbsolute(registryPath)) {
    const safeRegAbs = resolveRuntimeTargetPath(base, registryPath, { allowedRoots, strict: true });
    await mkdir(dirname(safeRegAbs), { recursive: true });
    await writeAtomicWithFsync(safeRegAbs, serialized, { baseDir: dirname(safeRegAbs) });
  } else {
    const absReg = await resolveContained(base, registryPath);
    await mkdir(dirname(absReg), { recursive: true });
    await writeFileAtomic(base, registryPath, serialized);
  }
  return { removedId: id, registry: payload };
}

export async function runSandboxExercise({ holdLock = true, simulateTimeout = true } = {}) {
  const rootDir = await mkdtemp(join(await realpath(tmpdir()), 'studio-runtime-sandbox-'));
  const stateDir = join(rootDir, 'state-store');
  const locksDir = join(rootDir, 'locks');
  const runsDir = join(rootDir, 'runs');
  const planPath = join(rootDir, 'execution-plan.md');
  await mkdir(locksDir, { recursive: true });
  await mkdir(runsDir, { recursive: true });

  await writeFile(
    planPath,
    [
      '# 隔离沙箱演练计划',
      '',
      '## Wave 1 — 沙箱三层长任务推进树',
      '',
      '### 阶段一：并发写集锁与哈希链初始化',
      '- [x] [SBX-01] 获取 Foundation 令牌排他锁 (`token-lock`)',
      '- [x] [SBX-02] 追加 `state-store` SHA-256 创世与步骤事件链 (blockedBy: SBX-01)',
      '',
      '### 阶段二：子进程监督与超时保护',
      '- [x] [SBX-03] 运行正常退出的轻量探针进程 (`EXITED`, blockedBy: SBX-02)',
      '- [/] [SBX-04] 运行受管超时强杀探针并保持沙箱排他锁待手动释放 (blockedBy: SBX-03)',
      '',
    ].join('\n'),
    'utf8',
  );

  const lockHandle = await acquireFilesystemLock(locksDir, 'sandbox-write-set.lock', {
    owner: `studio-sandbox-pid-${process.pid}`,
  });
  let lockHeld = true;

  const schemas = { 'sandbox.step': { 1: { type: 'object', additionalProperties: true } } };
  const store = await openStateStore(stateDir, { owner: `studio-sandbox-${process.pid}`, payloadSchemas: schemas });
  try {
    const tag = Date.now();
    await appendEvent(store, {
      eventId: `sbx-${tag}-1`,
      eventType: 'sandbox.step',
      payloadSchemaVersion: 1,
      producer: 'studio.sandbox',
      idempotencyKey: `idem-${tag}-1`,
      payload: { step: 'lock-acquired', timestamp: new Date().toISOString() },
    });
    await appendEvent(store, {
      eventId: `sbx-${tag}-2`,
      eventType: 'sandbox.step',
      payloadSchemaVersion: 1,
      producer: 'studio.sandbox',
      idempotencyKey: `idem-${tag}-2`,
      payload: { step: 'watchdog-probe-completed', timestamp: new Date().toISOString() },
    });
    await writeSnapshot(store, { stepsCompleted: 2 }, {
      reducer: prev => ({ stepsCompleted: (prev?.stepsCompleted ?? 0) + 1 }),
      initial: null,
      hostSessionRef: `sbx-${tag}`,
    });
  } finally {
    await closeStateStore(store);
  }

  await superviseProcess({
    command: process.execPath,
    args: ['-e', 'process.stdout.write("ok\\n")'],
    cwd: rootDir,
    timeoutPolicy: { maxSeconds: 5, killGraceSeconds: 1 },
    checkIntervalSeconds: 0.05,
    evidencePath: join(runsDir, 'healthy-probe.watchdog.json'),
  });
  if (simulateTimeout) {
    await superviseProcess({
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 10000)'],
      cwd: rootDir,
      timeoutPolicy: { maxSeconds: 0.15, killGraceSeconds: 0.1 },
      checkIntervalSeconds: 0.05,
      evidencePath: join(runsDir, 'timeout-guard.watchdog.json'),
    });
  }
  if (!holdLock) {
    await releaseFilesystemLock(lockHandle);
    lockHeld = false;
  }

  return {
    sandboxRoot: rootDir,
    isLockHeld: () => lockHeld,
    releaseLock: async () => {
      if (!lockHeld) return false;
      lockHeld = false;
      await releaseFilesystemLock(lockHandle);
      return true;
    },
    targetEntry: {
      id: 'foundation-live-sandbox',
      title: 'Foundation 实时隔离沙箱演练',
      badge: '实时沙箱',
      isSandbox: true,
      stateDir,
      planPath,
      runsDir,
      lockPaths: [locksDir],
    },
  };
}
