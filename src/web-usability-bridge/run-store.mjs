// @requirement REQ-STUDIO-022
// @feature STU024
// @scenario S-029
// Web 体验盲测运行目录定位、预构建命令确认持久化与三栏发现分桶

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  SAFE_RUN_ID_RE,
  WEB_USABILITY_THREE_COLUMNS,
  isNonEmptyString,
  isPathContainedWithin,
  isPlainObject,
} from './shared.mjs';

export function resolveFrozenJourneyPath(projectRoot, targetId, scenarioId, goalId) {
  return path.join(projectRoot, '.web-usability', 'journeys', targetId, scenarioId, `${goalId}.frozen.json`);
}

export function getWebUsabilityRunsBaseDir(runtimeDir) {
  return path.join(path.resolve(runtimeDir), 'web-usability', 'runs');
}

export function buildGoalSlotDirName(targetId, scenarioId, goalId) {
  return `${targetId}__${scenarioId}__${goalId}`;
}

/**
 * 仅在 Studio 受管运行目录下按安全 runId 查找运行目录，杜绝路径穿越。
 */
export function resolveRunDirById({ runtimeDir, runId }) {
  if (!runtimeDir || !isNonEmptyString(runId) || !SAFE_RUN_ID_RE.test(runId.trim())) {
    return null;
  }
  const safeId = runId.trim();
  const runsBase = getWebUsabilityRunsBaseDir(runtimeDir);
  if (!existsSync(runsBase)) return null;
  let slots;
  try {
    slots = readdirSync(runsBase, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const slot of slots) {
    if (!slot.isDirectory() || slot.isSymbolicLink()) continue;
    const candidate = path.join(runsBase, slot.name, safeId);
    if (existsSync(candidate) && isPathContainedWithin(runsBase, candidate)) {
      return candidate;
    }
  }
  return null;
}

export function findLatestRunForGoal({ runtimeDir, projectRoot, targetId, scenarioId, goalId }) {
  const candidates = [];
  const scanSlotDir = (slotDir) => {
    if (!slotDir || !existsSync(slotDir)) return;
    let entries;
    try {
      entries = readdirSync(slotDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const runDir = path.join(slotDir, ent.name);
      const receiptPath = path.join(runDir, 'receipt.json');
      if (!existsSync(receiptPath)) continue;
      try {
        const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
        if (
          receipt?.targetId === targetId
          && receipt?.scenarioId === scenarioId
          && receipt?.goalId === goalId
        ) {
          candidates.push({
            runId: ent.name,
            runDir,
            receiptPath,
            receipt,
            recordedAt: typeof receipt.recordedAt === 'string' ? receipt.recordedAt : '',
          });
        }
      } catch {
        // ignore corrupted dir
      }
    }
  };

  if (runtimeDir) {
    const slotDir = path.join(
      getWebUsabilityRunsBaseDir(runtimeDir),
      buildGoalSlotDirName(targetId, scenarioId, goalId),
    );
    scanSlotDir(slotDir);
  }
  // 兼容只读发现项目 .runs/web-usability/<slot> 下终端手跑产物
  if (projectRoot) {
    const projectRunsSlot = path.join(
      projectRoot,
      '.runs',
      'web-usability',
      buildGoalSlotDirName(targetId, scenarioId, goalId),
    );
    scanSlotDir(projectRunsSlot);
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.recordedAt !== b.recordedAt) return a.recordedAt > b.recordedAt ? -1 : 1;
    return a.runId > b.runId ? -1 : 1;
  });
  return candidates[0];
}

function getPrepareCommandAcksPath(runtimeDir) {
  if (!runtimeDir) return null;
  return path.join(path.resolve(runtimeDir), 'web-usability', 'prepare-command-acks.json');
}

export function readPrepareCommandAcks(runtimeDir) {
  const filePath = getPrepareCommandAcksPath(runtimeDir);
  if (!filePath || !existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return isPlainObject(parsed?.acknowledgedByConfigSha256) ? parsed.acknowledgedByConfigSha256 : {};
  } catch {
    return {};
  }
}

export async function recordPrepareCommandAck({ runtimeDir, configSha256, targetId, prepareCommand }) {
  const filePath = getPrepareCommandAcksPath(runtimeDir);
  if (!filePath || !configSha256) return;
  await mkdir(path.dirname(filePath), { recursive: true });
  const existing = readPrepareCommandAcks(runtimeDir);
  const next = {
    schemaVersion: '1.0',
    acknowledgedByConfigSha256: {
      ...existing,
      [configSha256]: {
        targetId: targetId || null,
        command: prepareCommand?.command || null,
        args: Array.isArray(prepareCommand?.args) ? prepareCommand.args : [],
        cwd: prepareCommand?.cwd || '.',
        timeoutMs: prepareCommand?.timeoutMs || null,
        acknowledgedAt: new Date().toISOString(),
      },
    },
  };
  const tmpFile = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmpFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await rename(tmpFile, filePath);
}

export function groupFindingsIntoThreeColumns(findings = [], dispositionsDoc = null) {
  const dispList = Array.isArray(dispositionsDoc?.dispositions) ? dispositionsDoc.dispositions : [];
  const byFindingId = new Map();
  for (const d of dispList) {
    if (!d?.findingId) continue;
    const arr = byFindingId.get(d.findingId) || [];
    arr.push(d);
    byFindingId.set(d.findingId, arr);
  }
  const columns = {
    P0: { ...WEB_USABILITY_THREE_COLUMNS.P0, items: [] },
    P1: { ...WEB_USABILITY_THREE_COLUMNS.P1, items: [] },
    P2: { ...WEB_USABILITY_THREE_COLUMNS.P2, items: [] },
  };
  for (const f of Array.isArray(findings) ? findings : []) {
    const sev = f?.severity === 'P0' || f?.severity === 'P1' || f?.severity === 'P2' ? f.severity : 'P2';
    const history = byFindingId.get(f.id) || [];
    const latestDisposition = history.length > 0 ? history[history.length - 1] : null;
    columns[sev].items.push({
      id: f.id,
      hop: f.hop,
      severity: sev,
      category: f.category || WEB_USABILITY_THREE_COLUMNS[sev].label,
      verdictCode: f.verdictCode || null,
      symptom: f.symptom,
      evidence: f.evidence,
      frameFile: f.frameFile || null,
      latestDisposition,
      dispositionHistory: history,
    });
  }
  return columns;
}
