// @requirement REQ-STUDIO-011
// @requirement REQ-STUDIO-019
// @feature STU014
// @feature STU022
// @scenario S-019
// @scenario S-027

/**
 * 盲测仓树扫描、纯文档豁免判定、草稿沙箱物化、禁网子进程执行与纯 SKILL.md 规则判定。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  assertSafePathWithinBase,
  buildStudioChildEnv,
  writeAtomicWithFsync,
} from '../runtime-store.mjs';
import { maskSensitiveLiterals } from '../sheet-guard.mjs';
import { isInsideBase, normalizePosixRel } from './vault.mjs';

const EXCLUDED_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.artifact-graph',
  '.artifacts',
  '.runs',
  '.cache',
  '.skill-family-studio',
  '.worktrees',
  '.tmp',
  'eval-vault',
  'private-samples',
  'runtime',
  'appdata',
  'build-env',
  'target',
]);

const BUSINESS_CODE_EXT_RE = /\.(?:mjs|cjs|js|ts|py)$/i;
const TEST_FILE_EXT_RE = /\.test\.(?:mjs|cjs|js|ts)$/i;

async function scanOverlayAndRepoTree({ repoReal, draftFilesOverlayDir = null }) {
  const filesMap = new Map(); // relPosix -> { absPath, source: 'repo'|'overlay' }

  const walk = async (rootDir, sourceKind) => {
    const startSt = await lstat(rootDir).catch(() => null);
    if (!startSt || startSt.isSymbolicLink() || !startSt.isDirectory()) return;
    const rootResolved = await realpath(rootDir).catch(() => null);
    if (!rootResolved) return;

    const visit = async absDir => {
      const entries = await readdir(absDir, { withFileTypes: true }).catch(() => []);
      for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (EXCLUDED_SCAN_DIRS.has(ent.name) || ent.isSymbolicLink()) continue;
        if (ent.name.startsWith('.') && ent.name !== '.studio-workspace.json') continue;
        const full = join(absDir, ent.name);
        const st = await lstat(full).catch(() => null);
        if (!st || st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          await visit(full);
        } else if (st.isFile()) {
          const rel = normalizePosixRel(relative(rootResolved, full));
          if (rel && !rel.split('/').includes('..')) {
            filesMap.set(rel, { absPath: full, source: sourceKind });
          }
        }
      }
    };
    await visit(rootResolved);
  };

  await walk(repoReal, 'repo');
  if (draftFilesOverlayDir) {
    await walk(resolve(String(draftFilesOverlayDir)), 'overlay');
  }
  return filesMap;
}

/**
 * 纯文档仓库豁免判定：同时扫描主仓与草稿叠加目录，确认无 eval-vault/cases/*.json、无任何 SKILL.md、
 * 无盲测脚本、且无 .mjs/.js/.ts/.py 业务源码时才返回 true。
 */
export async function isPureDocsExemptRepo({
  repoReal,
  draftFilesOverlayDir = null,
  evalVaultCasesDir = null,
} = {}) {
  const resolvedRepo = await realpath(resolve(String(repoReal || '.'))).catch(() => resolve(String(repoReal || '.')));

  if (evalVaultCasesDir) {
    const ents = await readdir(evalVaultCasesDir, { withFileTypes: true }).catch(() => []);
    if (ents.some(e => e.isFile() && e.name.endsWith('.json') && !e.isSymbolicLink())) {
      return false;
    }
  }

  for (const rootCandidate of [resolvedRepo, draftFilesOverlayDir].filter(Boolean)) {
    const inRepoCases = join(resolve(String(rootCandidate)), 'eval-vault', 'cases');
    const inRepoEnts = await readdir(inRepoCases, { withFileTypes: true }).catch(() => []);
    if (inRepoEnts.some(e => e.isFile() && e.name.endsWith('.json') && !e.isSymbolicLink())) {
      return false;
    }
  }

  const filesMap = await scanOverlayAndRepoTree({
    repoReal: resolvedRepo,
    draftFilesOverlayDir,
  });

  for (const [rel, meta] of filesMap.entries()) {
    const base = basename(rel);
    if (base === 'SKILL.md' || base.toLowerCase() === 'skill.md') {
      return false;
    }
    if (rel === 'scripts/blind-eval.mjs' || rel === 'src/blind-eval.mjs') {
      return false;
    }
    if (BUSINESS_CODE_EXT_RE.test(base)) {
      return false;
    }
    if (base === 'package.json') {
      try {
        const pkg = JSON.parse(await readFile(meta.absPath, 'utf8'));
        if (pkg?.studio?.blindEvalEntry) return false;
      } catch {}
    }
  }

  return true;
}

function resolveSafeOverlayOrRepoRel(relRaw) {
  const norm = normalizePosixRel(relRaw).replace(/^\.\//, '');
  if (!norm || isAbsolute(norm) || norm.includes('\0') || norm.split('/').includes('..')) {
    return null;
  }
  return norm;
}

export async function resolveBlindEvalEntryAndCodePresence({ repoReal, draftFilesOverlayDir = null }) {
  const filesMap = await scanOverlayAndRepoTree({ repoReal, draftFilesOverlayDir });

  let pkgBlindEntry = null;
  const pkgInfo = filesMap.get('package.json');
  if (pkgInfo) {
    try {
      const pkg = JSON.parse(await readFile(pkgInfo.absPath, 'utf8'));
      if (typeof pkg?.studio?.blindEvalEntry === 'string' && pkg.studio.blindEvalEntry.trim()) {
        pkgBlindEntry = resolveSafeOverlayOrRepoRel(pkg.studio.blindEvalEntry.trim());
      }
    } catch {}
  }

  const entryCandidates = [
    pkgBlindEntry,
    'scripts/blind-eval.mjs',
    'src/blind-eval.mjs',
  ].filter(Boolean);

  let resolvedEntryRel = null;
  for (const rel of entryCandidates) {
    if (filesMap.has(rel)) {
      resolvedEntryRel = rel;
      break;
    }
  }

  let hasBusinessSource = false;
  const skillMdEntries = [];
  for (const [rel, meta] of filesMap.entries()) {
    const base = basename(rel);
    if (base === 'SKILL.md') {
      skillMdEntries.push({ rel, absPath: meta.absPath });
    }
    if (rel === resolvedEntryRel) continue;
    if (TEST_FILE_EXT_RE.test(base)) continue;
    if (
      (rel.startsWith('src/') || rel.startsWith('scripts/') || /^packages\/[^/]+\/src\//.test(rel) || !rel.includes('/'))
      && BUSINESS_CODE_EXT_RE.test(base)
      && rel !== 'scripts/blind-eval.mjs'
      && rel !== 'src/blind-eval.mjs'
    ) {
      hasBusinessSource = true;
    }
  }

  return {
    filesMap,
    resolvedEntryRel,
    hasBusinessSource,
    skillMdEntries,
  };
}

async function linkReadonlyNodeModules(targetRepoDir, repoReal) {
  const candidates = [
    { src: join(repoReal, 'node_modules'), dest: join(targetRepoDir, 'node_modules'), boundary: repoReal },
    { src: join(dirname(repoReal), 'node_modules'), dest: join(dirname(targetRepoDir), 'node_modules'), boundary: dirname(repoReal) },
  ];
  if (!existsSync(join(dirname(repoReal), 'node_modules')) && existsSync(join(dirname(dirname(repoReal)), 'node_modules'))) {
    candidates.push({
      src: join(dirname(dirname(repoReal)), 'node_modules'),
      dest: join(dirname(targetRepoDir), 'node_modules'),
      boundary: dirname(dirname(repoReal)),
    });
  }
  for (const item of candidates) {
    if (!existsSync(item.src) || existsSync(item.dest)) continue;
    const realNm = await realpath(item.src).catch(() => null);
    if (!realNm) continue;
    const boundaryReal = await realpath(item.boundary).catch(() => resolve(item.boundary));
    if (!isInsideBase(boundaryReal, realNm)) continue;
    await symlink(realNm, item.dest, process.platform === 'win32' ? 'junction' : 'dir').catch(() => {});
  }
}

export async function materializeSandboxForDraft({ repoReal, filesMap }) {
  const container = await realpath(await mkdtemp(join(tmpdir(), 'sfs-blind-sandbox-')));
  const workDir = join(container, basename(repoReal) || 'repo');
  await mkdir(workDir, { recursive: true });

  const copyEntries = [];
  for (const [rel, meta] of filesMap.entries()) {
    const destAbs = await assertSafePathWithinBase(workDir, join(workDir, rel));
    await mkdir(dirname(destAbs), { recursive: true });
    const raw = await readFile(meta.absPath);
    await writeAtomicWithFsync(destAbs, raw, { baseDir: workDir });
    copyEntries.push(rel);
  }

  await linkReadonlyNodeModules(workDir, repoReal);
  return {
    workDir,
    cleanup: () => rm(container, { recursive: true, force: true }).catch(() => {}),
  };
}

function buildMinimalSubprocessEnv() {
  const effectivePath = `${dirname(process.execPath)}${delimiter}${process.env.PATH || ''}`;
  return buildStudioChildEnv({
    PATH: effectivePath,
    HOME: tmpdir(),
    TMPDIR: tmpdir(),
    LANG: process.env.LANG || 'C.UTF-8',
    CI: '1',
    NO_COLOR: '1',
  });
}

export async function spawnBlindEvalSubprocess({ entryAbsPath, cwd, payload, timeoutMs = 30_000, extraSecrets = [] }) {
  return new Promise(resolvePromise => {
    const child = spawn(process.execPath, [entryAbsPath], {
      cwd,
      shell: false,
      env: buildMinimalSubprocessEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      resolvePromise({
        ok: false,
        timedOut: true,
        exitCode: 124,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: maskSensitiveLiterals(Buffer.concat(stderrChunks).toString('utf8'), { extraSecrets }),
      });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', chunk => stdoutChunks.push(chunk));
    child.stderr?.on('data', chunk => stderrChunks.push(chunk));

    child.once('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ok: false,
        exitCode: 1,
        stdout: '',
        stderr: maskSensitiveLiterals(err?.message || 'spawn error', { extraSecrets }),
      });
    });

    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
      const stderrText = maskSensitiveLiterals(Buffer.concat(stderrChunks).toString('utf8').trim(), { extraSecrets });
      if (code !== 0) {
        resolvePromise({
          ok: false,
          exitCode: code ?? 1,
          stdout: stdoutText,
          stderr: stderrText,
        });
        return;
      }

      let parsed = null;
      try {
        parsed = JSON.parse(stdoutText);
      } catch {
        const lines = stdoutText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i -= 1) {
          try {
            parsed = JSON.parse(lines[i]);
            break;
          } catch {}
        }
      }
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.verdicts)) {
        resolvePromise({
          ok: false,
          exitCode: 0,
          malformedJson: true,
          stdout: stdoutText,
          stderr: stderrText,
        });
        return;
      }

      resolvePromise({
        ok: true,
        exitCode: 0,
        verdicts: parsed.verdicts,
        stderr: stderrText,
      });
    });

    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
      child.stdin.end();
    } catch {}
  });
}

export function evaluatePureSkillMdDeterministically(skillMdTexts, sanitizedItems) {
  const combinedMd = skillMdTexts.join('\n');
  const maxThresholds = [];
  const minThresholds = [];
  const forbiddenKeywords = new Set([
    '超标',
    '超限',
    '超额',
    '漏开发票',
    '漏发票',
    '未附发票',
    '缺少发票',
    '违规',
    '造假',
    '伪造',
    '越权',
    '黑名单',
    '底价外泄',
    '未批先采',
  ]);

  const lines = combinedMd.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const isConstraintLine = /(?:严禁|禁止|不得|不可|拦截|驳回|超标|上限|封顶|阈值|红线|不超过|不低于|<=|>=|<|>)/.test(line);
    if (!isConstraintLine) continue;

    // 提取上限数字红线，如 "超过 500 元" / "上限 500" / "<= 500" / "> 500"
    let m;
    const maxRe = /(?:不超过|上限|封顶|<=|不得超过|不可超过|超过|高于|>)\s*(\d+(?:\.\d+)?)/g;
    while ((m = maxRe.exec(line)) !== null) {
      const val = Number(m[1]);
      if (Number.isFinite(val)) maxThresholds.push(val);
    }
    const minRe = /(?:不低于|下限|至少|>=|低于|<)\s*(\d+(?:\.\d+)?)/g;
    while ((m = minRe.exec(line)) !== null) {
      const val = Number(m[1]);
      if (Number.isFinite(val)) minThresholds.push(val);
    }

    // 提取禁用短语条款中的核心词
    const clauseMatch = /(?:严禁|禁止|不得|不可|拦截|驳回)(?:出现|存在|放行|通过)?([^，。；;\n]{2,18})/g;
    let cm;
    while ((cm = clauseMatch.exec(line)) !== null) {
      const phrase = cm[1].trim().replace(/^[的了与及]/, '');
      if (phrase.length >= 2 && phrase.length <= 14 && !/^\d+$/.test(phrase)) {
        forbiddenKeywords.add(phrase);
      }
    }
  }

  return sanitizedItems.map(item => {
    const text = String(item.sampleInput || '');
    if (!combinedMd.trim() || !text.trim()) {
      return { caseId: item.caseId, actual: null };
    }

    // 检查显式数值门槛是否超限（若样例带了 ruleThreshold 与 comparator）
    if (item.hasSyntheticNumericInput && item.ruleThreshold !== null && item.comparator) {
      const nums = (text.match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
      const val = nums.length > 0 ? nums[nums.length - 1] : null;
      if (val !== null) {
        const th = Number(item.ruleThreshold);
        const blocked = (
          (item.comparator === '>' && val > th)
          || (item.comparator === '>=' && val >= th)
          || (item.comparator === '<' && val < th)
          || (item.comparator === '<=' && val <= th)
        );
        return { caseId: item.caseId, actual: blocked ? 'block' : 'allow' };
      }
    }

    // 检查纯文本中的红线关键词或数值阈值违背
    for (const kw of forbiddenKeywords) {
      const idx = text.indexOf(kw);
      if (idx >= 0) {
        const before = text.slice(Math.max(0, idx - 3), idx);
        if (!/(?:无|未|非|不|排除)$/.test(before)) {
          return { caseId: item.caseId, actual: 'block' };
        }
      }
    }

    const numMatches = (text.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);
    for (const n of numMatches) {
      if (maxThresholds.some(maxVal => n > maxVal && maxVal > 0)) {
        return { caseId: item.caseId, actual: 'block' };
      }
    }

    return { caseId: item.caseId, actual: 'allow' };
  });
}

export function isNumericComparisonCase(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (rec.ruleKind === 'numeric_threshold') return true;
  if (rec.isNumericComparisonRule === true || rec.requiresNumericThreshold === true) return true;
  if (
    rec.hasSyntheticNumericInput === false
    && String(rec.sampleInput ?? rec.redactedExcerpt ?? '').includes('[已脱敏数值]')
    && /(?:>|>=|<|<=|超过|高于|低于|上限|门槛)/.test(`${rec.title || ''} ${rec.sampleInput || ''} ${rec.redactedExcerpt || ''}`)
  ) {
    return true;
  }
  return false;
}
