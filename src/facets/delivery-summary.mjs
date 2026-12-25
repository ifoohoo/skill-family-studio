// @requirement REQ-STUDIO-028
// @spec SPEC-STUDIO-FULL-LIFECYCLE-CLOSURE-20261214
// 非技能族与通用项目 Stage 5 交付就绪只读概览采集器（异步零阻塞、--no-optional-locks 零写副作用、防父级 Git 越界刺探）。

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { listReturnSamples, parsePorcelainV1Z, readPendingConfirmStore } from '../runtime-store.mjs';
import { buildCausalAcceptance } from '../guard/causal-acceptance.mjs';

const execFileAsync = promisify(execFile);
const MAX_RECENT_COMMITS = 5;

function buildSafeGitEnv(repoReal) {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/local/bin',
    HOME: process.env.HOME || '',
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_CEILING_DIRECTORIES: dirname(repoReal),
  };
}

async function runReadonlyGit(repoReal, args) {
  const { stdout } = await execFileAsync(
    'git',
    ['--no-optional-locks', '-c', 'core.quotePath=false', ...args],
    {
      cwd: repoReal,
      timeout: 3000,
      maxBuffer: 512 * 1024,
      env: buildSafeGitEnv(repoReal),
    },
  );
  return String(stdout || '');
}

export async function inspectRepoDeliverySummary({
  repoReal,
  repoId = null,
  storageRoot = null,
  homeDir = null,
  runtimeBaseDir = null,
  runId = null,
  includeCausalAcceptance = true,
} = {}) {
  const absRepo = await realpath(resolve(String(repoReal || '.'))).catch(() => resolve(String(repoReal || '.')));
  const storageWorkspaceRoot = storageRoot || absRepo;
  const [returnRes, pendingConfirmRes] = await Promise.all([
    listReturnSamples({
      workspaceRoot: storageWorkspaceRoot,
      homeDir,
      runtimeBaseDir,
      includeResolved: false,
    }).catch(() => ({ openCount: 0, openItems: [] })),
    readPendingConfirmStore({
      workspaceRoot: storageWorkspaceRoot,
      homeDir,
      runtimeBaseDir,
    }).catch(() => ({ pendingConfirmCount: 0 })),
  ]);
  const pendingConfirmCount = Number(pendingConfirmRes?.pendingConfirmCount || 0);

  const emptyGit = {
    ok: true,
    hasGit: false,
    hasHeadCommit: false,
    branch: null,
    headSha: null,
    headSubject: null,
    dirtyCount: 0,
    stagedCount: 0,
    untrackedCount: 0,
    untrackedFiles: [],
    changedFiles: [],
    changedFilesTruncated: false,
    recentCommits: [],
    openReturnCount: Number(returnRes?.openCount || 0),
    pendingConfirmCount,
  };

  let topLevelReal;
  try {
    const rawTop = (await runReadonlyGit(absRepo, ['rev-parse', '--show-toplevel'])).trim();
    if (!rawTop) return emptyGit;
    topLevelReal = await realpath(resolve(rawTop)).catch(() => resolve(rawTop));
  } catch {
    return emptyGit;
  }

  // 严格防向上刺探父目录 Git 仓
  if (topLevelReal !== absRepo) {
    return emptyGit;
  }

  const branchOut = await runReadonlyGit(absRepo, ['symbolic-ref', '--short', 'HEAD'])
    .catch(() => runReadonlyGit(absRepo, ['rev-parse', '--abbrev-ref', 'HEAD']))
    .catch(() => '');
  const branch = branchOut.trim() || 'HEAD';

  let hasHeadCommit = false;
  let headSha = null;
  let headSubject = null;
  let recentCommits = [];
  try {
    const headRaw = (await runReadonlyGit(absRepo, ['rev-parse', '--short=8', 'HEAD'])).trim();
    if (headRaw) {
      hasHeadCommit = true;
      headSha = headRaw;
      const logOut = await runReadonlyGit(
        absRepo,
        ['log', `-n${MAX_RECENT_COMMITS}`, '--format=%h\x1f%s\x1f%cs'],
      ).catch(() => '');
      recentCommits = logOut
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => {
          const [sha, subject, date] = line.split('\x1f');
          return {
            sha: String(sha || '').slice(0, 16),
            subject: String(subject || '').slice(0, 160),
            date: String(date || '').slice(0, 32),
          };
        });
      headSubject = recentCommits[0]?.subject || null;
    }
  } catch {
    hasHeadCommit = false;
  }

  const statusOut = await runReadonlyGit(absRepo, ['status', '--porcelain']).catch(() => '');
  const statusZOut = await runReadonlyGit(absRepo, ['status', '--porcelain', '-z', '-uall']).catch(() => '');
  const rawLines = statusOut.split('\n').filter(line => line.length >= 3);
  const entries = parsePorcelainV1Z(statusZOut);
  let stagedCount = 0;
  let untrackedCount = 0;
  const untrackedFiles = [];
  const changedFiles = [];
  for (const entry of entries) {
    const xy = String(entry.status || '').padEnd(2, ' ').slice(0, 2);
    const filePath = String(entry.path || '').replace(/\\/g, '/').trim();
    if (!filePath) continue;
    const isUntracked = xy === '??';
    if (isUntracked) {
      untrackedCount += 1;
      untrackedFiles.push(filePath);
    } else if (xy[0] && xy[0] !== ' ') {
      stagedCount += 1;
    }
    changedFiles.push({
      status: xy.trim() || 'M',
      path: filePath,
      ...(entry.sourcePath ? { originalPath: String(entry.sourcePath).replace(/\\/g, '/') } : {}),
      ...(isUntracked ? { untracked: true } : {}),
    });
  }

  const statusDigest = createHash('sha256')
    .update(`${branch}|${headSha || ''}|${statusOut}`)
    .digest('hex');

  let causalAcceptance = null;
  if (includeCausalAcceptance) {
    try {
      causalAcceptance = await buildCausalAcceptance({
        repoReal: absRepo,
        repoId,
        homeDir,
        runtimeBaseDir,
        runId,
      });
    } catch {
      causalAcceptance = null;
    }
  }

  return {
    ok: true,
    hasGit: true,
    hasHeadCommit,
    branch,
    headSha,
    headSubject,
    statusDigest,
    dirtyCount: rawLines.length,
    stagedCount,
    untrackedCount,
    untrackedFiles,
    changedFiles,
    changedFilesTruncated: false,
    recentCommits,
    openReturnCount: Number(returnRes?.openCount || 0),
    pendingConfirmCount,
    ...(causalAcceptance ? { causalAcceptance } : {}),
  };
}
