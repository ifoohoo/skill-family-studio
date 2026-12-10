// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU010
// @feature STU018
// @feature STU022
// @scenario S-015
// @scenario S-023
// @scenario S-027

import { existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  basename,
  dirname,
  join,
  resolve,
} from 'node:path';
import { readFileContained, resolveContained } from 'skill-family-harness-node';
import { ensureFixedDraftWorktree } from '../execution-txn-manager.mjs';
import { listBoundCredentialProfiles, loadBoundCredentialSecrets, readUiState } from '../runtime-store.mjs';
import { inspectPublicChatSensitivity, maskSensitiveLiterals } from '../sheet-guard.mjs';
import {
  isRegularFileNoFollow,
  pickUsableCredentialProfile,
  readPreferencesSafe,
  sanitizeSegment,
  selectEffectiveHostId,
} from './environment.mjs';

const PIPELINE_SANDBOX_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.worktrees',
  '.tmp',
  '.cache',
  '.skill-family-studio',
  '.runs',
  '_archives',
  '_worktrees',
  '_runs',
]);

export async function resolveSecurityContext({
  workspaceRoot = '.',
  homeDir = null,
  runtimeBaseDir = null,
  extraSecrets = [],
  preferredCredentialId = undefined,
} = {}) {
  const [uiRead, bound, boundViews, prefsWrap] = await Promise.all([
    readUiState({ workspaceRoot: workspaceRoot || '.', homeDir, runtimeBaseDir }).catch(() => null),
    loadBoundCredentialSecrets({ homeDir, runtimeBaseDir }).catch(() => ({ profiles: [], secretLiterals: [] })),
    listBoundCredentialProfiles({ homeDir, runtimeBaseDir }).catch(() => ({ ok: true, profiles: [] })),
    readPreferencesSafe(homeDir).catch(() => ({ preferences: {} })),
  ]);
  const endpointTier = uiRead?.state?.securityTier === 'intranet' ? 'intranet_private' : 'public_cloud';
  const profiles = Array.isArray(bound?.profiles) ? bound.profiles : [];
  const profileViews = Array.isArray(boundViews?.profiles) ? boundViews.profiles : [];
  const effPrefCredId = preferredCredentialId !== undefined
    ? preferredCredentialId
    : (prefsWrap?.preferences?.preferredCredentialId ?? null);
  const usableCredential = pickUsableCredentialProfile(profiles, effPrefCredId, profileViews);
  const secretLiterals = [...new Set([
    ...(Array.isArray(bound?.secretLiterals) ? bound.secretLiterals : []),
    ...(Array.isArray(extraSecrets) ? extraSecrets : []),
  ].filter(v => typeof v === 'string' && v.length >= 4))];
  return {
    endpointTier,
    profiles,
    profileViews,
    preferredCredentialId: effPrefCredId,
    usableCredential,
    secretLiterals,
  };
}

export function assertSafeChatOrSampleInput(text, { endpointTier = 'public_cloud', extraSecrets = [] } = {}) {
  const raw = String(text ?? '');
  if (!raw.trim()) return;
  const scan = inspectPublicChatSensitivity(raw, { endpointTier, extraSecrets });
  if (scan.intercepted) {
    throw Object.assign(
      new Error('输入中包含未脱敏机密凭据、敏感表格列或公网商密底价数值，已被安全守卫拦截。'),
      {
        statusCode: 409,
        code: scan.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
        reasons: scan.reasons,
        sensitiveColumns: scan.sensitiveColumns,
        maskedPreview: scan.maskedText,
      },
    );
  }
}

export function maskStructuredDeep(val, options = {}, seen = new WeakSet()) {
  if (typeof val === 'string') {
    return maskSensitiveLiterals(val, options);
  }
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return val;
  seen.add(val);
  if (Array.isArray(val)) {
    return val.map(item => maskStructuredDeep(item, options, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = maskStructuredDeep(v, options, seen);
  }
  return out;
}

export async function resolveHostForExecution(
  hostId,
  driver,
) {
  const hosts = await driver.probeAvailableHosts().catch(() => []);
  const requested = typeof hostId === 'string' && hostId.trim() ? hostId.trim().toLowerCase() : 'auto';

  if (requested === 'loopback-api-key') {
    return { hostId: null, mode: null };
  }

  if (requested !== 'auto') {
    const exact = hosts.find(h => h?.hostId === requested && h.available);
    if (exact && typeof driver?.runManagedHostCliSession === 'function') {
      return { hostId: exact.hostId, mode: 'cli' };
    }
    return { hostId: null, mode: null };
  }

  const cliHost = selectEffectiveHostId(hosts, 'auto');
  if (cliHost && typeof driver?.runManagedHostCliSession === 'function') {
    return { hostId: cliHost, mode: 'cli' };
  }
  return { hostId: null, mode: null };
}

export async function resolvePipelineOverlayDir(draftFilesOverlayDir, { createIfMissing = false } = {}) {
  if (typeof draftFilesOverlayDir !== 'string' || !draftFilesOverlayDir.trim()) {
    return null;
  }
  const abs = resolve(draftFilesOverlayDir.trim());
  let st = null;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw Object.assign(new Error(`无法安全访问草稿叠加目录：${err?.message || abs}`), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
  }
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw Object.assign(new Error('草稿叠加目录不能为符号链接或非目录路径。'), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
    return realpath(abs);
  }
  if (!createIfMissing) return null;
  await mkdir(abs, { recursive: true });
  return realpath(abs);
}

async function copyTreeRejectingSymlinksForPipeline(srcDir, destDir) {
  const entries = await readdir(srcDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (PIPELINE_SANDBOX_SKIP_DIRS.has(ent.name) || ent.name === '.DS_Store') continue;
    const srcPath = join(srcDir, ent.name);
    const st = await lstat(srcPath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`沙箱合成拒绝符号链接：${ent.name}`), {
        statusCode: 400,
        code: 'SYMLINK_FORBIDDEN',
      });
    }
    const destPath = join(destDir, ent.name);
    if (st.isDirectory()) {
      await mkdir(destPath, { recursive: true });
      await copyTreeRejectingSymlinksForPipeline(srcPath, destPath);
    } else if (st.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

export async function preparePipelineDraftSandbox(repoReal, overlayReal, options = {}) {
  const useFixed = Boolean(options?.fixedWorktree || options?.sliceId);
  if (useFixed) {
    const wt = await ensureFixedDraftWorktree({
      repoReal,
      overlayReal,
      sliceId: options?.sliceId || 'v2-draft',
      runtimeBaseDir: options?.runtimeBaseDir ?? null,
      homeDir: options?.homeDir ?? null,
    });
    return {
      sandboxContainer: dirname(wt.worktreeDir),
      sandboxWorkDir: wt.worktreeDir,
      sliceId: wt.sliceId,
      fixedWorktree: true,
      cleanup: async () => {},
    };
  }
  const sandboxContainer = await realpath(await mkdtemp(join(tmpdir(), 'sfs-pipe-sbx-')));
  const sandboxWorkDir = join(sandboxContainer, basename(repoReal) || 'repo');
  try {
    await mkdir(sandboxWorkDir, { recursive: true });
    await copyTreeRejectingSymlinksForPipeline(repoReal, sandboxWorkDir);
    if (overlayReal) {
      await copyTreeRejectingSymlinksForPipeline(overlayReal, sandboxWorkDir);
    }
    const nmSrc = join(repoReal, 'node_modules');
    const nmDest = join(sandboxWorkDir, 'node_modules');
    if (existsSync(nmSrc) && !existsSync(nmDest)) {
      const nmReal = await realpath(nmSrc).catch(() => null);
      if (nmReal) {
        await symlink(nmReal, nmDest, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
      }
    }
    return {
      sandboxContainer,
      sandboxWorkDir,
      cleanup: () => rm(sandboxContainer, { recursive: true, force: true }).catch(() => {}),
    };
  } catch (err) {
    await rm(sandboxContainer, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function isRegularFileInOverlayOrRepo(repoReal, overlayReal, relPath) {
  if (overlayReal && (await isRegularFileNoFollow(join(overlayReal, relPath)))) {
    return true;
  }
  return isRegularFileNoFollow(join(repoReal, relPath));
}

export async function readOverlayAwareContained(repoReal, overlayReal, relPath) {
  if (overlayReal && (await isRegularFileNoFollow(join(overlayReal, relPath)))) {
    return readFileContained(overlayReal, relPath, { encoding: 'utf8' });
  }
  return readFileContained(repoReal, relPath, { encoding: 'utf8' });
}

export async function readOverlayAwareBytes(repoReal, overlayReal, relPath) {
  if (overlayReal && (await isRegularFileNoFollow(join(overlayReal, relPath)))) {
    const absPath = await resolveContained(overlayReal, relPath);
    return readFile(absPath);
  }
  const absPath = await resolveContained(repoReal, relPath);
  return readFile(absPath);
}

export function buildManagedSessionMetadata(subjectId, bundleId) {
  const safeId = sanitizeSegment(subjectId, 'studio-task');
  return {
    subject: {
      id: safeId,
      kind: 'workspace_task',
      version: '0.6.0',
      blueprintRef: null,
    },
    attempt: {
      attemptId: `att-${sanitizeSegment(bundleId, 'run')}`,
      criteriaCommitmentSha256: null,
      allowedWriteSetSha256: null,
    },
  };
}
