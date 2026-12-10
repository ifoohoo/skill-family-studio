// @requirement REQ-STUDIO-019
// @feature STU003
// @feature STU008
// @feature STU022
// @scenario S-013
// @scenario S-027
// STB 桥接层共享路径探测、子进程环境隔离、SFA 对账调用与证据分片归集辅助模块。

import { execFile } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { writeFileAtomic } from 'skill-family-harness-node';

const execFileAsync = promisify(execFile);

const BRIDGE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_PKG_ROOT = path.resolve(BRIDGE_DIR, '../..');
export const WORKSPACE_CANDIDATE_ROOT = path.resolve(STUDIO_PKG_ROOT, '../..');
export const IS_SOURCE_CHECKOUT = path.basename(path.dirname(STUDIO_PKG_ROOT)) === 'packages'
  && !STUDIO_PKG_ROOT.split(path.sep).includes('node_modules');

const SUBPROCESS_ENV_ALLOWLIST = Object.freeze([
  'PATH',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'LC_ALL',
]);

export function buildMinimalSubprocessEnv(overrides = {}) {
  const env = {};
  for (const key of SUBPROCESS_ENV_ALLOWLIST) {
    if (typeof process.env[key] === 'string' && process.env[key].length > 0) {
      env[key] = process.env[key];
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'string') env[k] = v;
  }
  return env;
}

export async function readJsonSafe(absPath) {
  try {
    return JSON.parse(await readFile(absPath, 'utf8'));
  } catch {
    return null;
  }
}

export function isRegularNonSymlinkFile(candidatePath) {
  try {
    const st = lstatSync(candidatePath);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

export function isNonSymlinkDir(candidatePath) {
  try {
    const st = lstatSync(candidatePath);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

export async function invokeSfaAuditStbAsync({ sfaTool, auditIn, auditOut }) {
  try {
    await execFileAsync(
      'python3',
      [
        '-B',
        sfaTool,
        'audit-stb',
        '--stb-root', auditIn,
        '--stb', 'bundle.json',
        '--output-root', auditOut,
        '--report-output', 'report.json',
        '--conclusion-output', 'conclusion.json',
      ],
      {
        encoding: 'utf8',
        timeout: 20000,
        maxBuffer: 4 * 1024 * 1024,
        env: buildMinimalSubprocessEnv({ SFA_FOUNDATION_NODE: process.execPath }),
      },
    );
  } catch (err) {
    // SFA audit-stb exits 1 when suspected fabrication or findings are detected; exit >= 2 is execution error.
    if (err?.code === 1) return;
    throw new Error(`SFA audit-stb 对账执行异常（退出码 ${String(err?.code)}）：${err?.stderr || err?.stdout || err?.message}`);
  }
}

export async function stageBundleEvidenceRefs({ boundBundle, trDir, auditIn, studioTracesDir }) {
  await mkdir(studioTracesDir, { recursive: true });
  for (const ev of boundBundle.evidenceRefs || []) {
    const rel = ev.relativePath;
    if (typeof rel === 'string' && !path.isAbsolute(rel) && !rel.split('/').includes('..')) {
      const srcEv = path.join(trDir, rel);
      if (existsSync(srcEv)) {
        const dstAudit = path.join(auditIn, rel);
        await mkdir(path.dirname(dstAudit), { recursive: true });
        await copyFile(srcEv, dstAudit);
        const evContent = await readFile(srcEv, 'utf8');
        await writeFileAtomic(studioTracesDir, rel, evContent);
      }
    }
  }
}
