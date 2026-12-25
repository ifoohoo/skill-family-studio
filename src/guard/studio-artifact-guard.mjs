// @requirement REQ-STUDIO-019
// @requirement REQ-STUDIO-040
// @spec SPEC-STUDIO-20261225
// @feature STU002
// @feature STU022
// @scenario S-027

import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendGuardAuditEvent } from './guard-audit-chain.mjs';
import {
  computeGuardRuntimeDir,
  evaluateManagedWriteTarget,
  findManagedRepoAnchor,
  matchRescueTarget,
  readActiveRunCandidate,
  readAgentsMdTextSafe,
  readGuardStateSync,
  readRescueWindowSync,
  scanManagedCommandForSealedPaths,
  verifyActiveRunForGuard,
} from './studio-guard-managed-policy.mjs';

const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'write_to_file',
  'replace_file_content', 'multi_replace_file_content',
  'write', 'edit', 'multiedit', 'notebookedit',
]);
const CMD_TOOLS = new Set([
  'run_command', 'bash', 'shell', 'execute_command', 'exec_command', 'terminal',
]);
const ALLOWED_INBOX_DIRS = new Set(['.artifact-inbox', '.runs']);
const PROTECTED_TOP_DIRS = new Set([
  'artifacts', 'src', 'packages', 'skills', 'webapp', 'scripts', 'test', 'tests', 'bin',
  'app', 'scenes', 'shared', 'tools', 'ui', 'integrations',
]);
const PROTECTED_ROOT_FILES = new Set([
  'package.json', '.projenrc.js', 'artifact-graph.config.yaml',
  'agent-methods.yaml', 'traceability-version-lock.json',
]);
const DANGEROUS_ENV_VARS = new Set([
  'RIPGREP_CONFIG_PATH', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_EXTERNAL_DIFF',
  'GIT_PAGER', 'PAGER', 'GIT_SSH_COMMAND', 'GIT_EDITOR', 'EDITOR', 'VISUAL',
]);
const DANGEROUS_GIT_CONFIG_RE = /(?:fsmonitor|external|textconv|pager|sshcommand|hookspath|\[include|includeif)/i;
const SIMPLE_RO_CMDS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'pwd', 'which']);
const GIT_RO_SUBCMDS = new Set(['status', 'diff', 'log', 'show', 'rev-parse']);
const GIT_BRANCH_ALLOWED_FLAGS = new Set([
  '--list', '--show-current', '-a', '-r', '-v', '-vv', '--all', '--remotes', '--verbose',
]);
const GIT_GLOBAL_SAFE_FLAGS = new Set([
  '--no-pager', '--no-optional-locks', '--literal-pathspecs',
  '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs',
]);
const AG_RO_SUBCMDS = new Set([
  'validate', 'scan', 'query', 'impact', 'inbox', 'doctor', 'read-proof', 'coverage',
]);
const STUDIO_RO_SUBCMDS = new Set(['doctor', 'snapshot', 'check-gates', 'inspect-setup']);
const NODE_FORBIDDEN_FLAGS = new Set([
  '-e', '--eval', '-p', '--print', '-r', '--require',
  '--import', '--loader', '--experimental-loader', '--input-type',
]);
const ENV_SPOOF_RE = /(?:^|[\s;&|"'\\])SKILL_FAMILY_STUDIO_SESSION\s*=/;
const DANGEROUS_ENV_INLINE_RE = new RegExp(
  `(?:^|[\\s;&|"'\\\\])(?:${[...DANGEROUS_ENV_VARS].join('|')})\\s*=`, 'i',
);
const GUARD_MUTATE_RE = /\bskill-family-studio\b[^\n;&|]*\bguard\s+(?:install|uninstall)\b/i;
const AGENTS_REF_RE = /(?:^|[\s"'=:/\\;&|])\.agents(?:$|[\s"'/\\;&|])/i;
const RESCUE_REF_RE = /bootstrap-rescue\.json/i;
const APPROVAL_STUB_REF_RE = /(?:contract-relaxation-approvals|baseline-final-signoffs)\.json/i;
const MAX_RESCUE_WINDOW_SEC = 1800;

const ALLOW = Object.freeze({ decision: 'allow' });
const deny = (code, reason) => ({ decision: 'deny', code, reason });
const pathModFor = (platform) => (platform === 'win32' ? path.win32 : path.posix);

function assertValidPath(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.includes('\0')) {
    throw new Error(`Invalid ${label}`);
  }
}

export function normalizeForCompare(absPath, platform = process.platform) {
  assertValidPath(absPath, 'path');
  let norm = absPath;
  if (platform === 'win32') {
    norm = norm.replace(/^\\\\\?\\/, '').replace(/^\/\/\?\//, '').replace(/\\/g, '/').replace(/\/+/g, '/');
    if (norm.length > 3 && norm.endsWith('/')) norm = norm.replace(/\/+$/, '');
  } else {
    norm = norm.replace(/\/+/g, '/');
    if (norm.length > 1 && norm.endsWith('/')) norm = norm.replace(/\/+$/, '');
  }
  return platform === 'win32' || platform === 'darwin' ? norm.toLowerCase() : norm;
}

export function isPathEqualOrInside(targetAbs, baseAbs, platform = process.platform) {
  const target = normalizeForCompare(targetAbs, platform);
  const base = normalizeForCompare(baseAbs, platform);
  if (target === base) return true;
  const prefix = base.endsWith('/') ? base : `${base}/`;
  return target.startsWith(prefix);
}

export function resolveNearestRealPath(candidatePath, baseDir, platform = process.platform) {
  assertValidPath(candidatePath, 'candidatePath');
  const p = pathModFor(platform);
  let expanded = candidatePath;
  if (expanded === '~' || expanded.startsWith('~/') || (platform === 'win32' && expanded.startsWith('~\\'))) {
    const home = homedir();
    assertValidPath(home, 'homeDir');
    expanded = expanded === '~' ? home : p.join(home, expanded.slice(2));
  }
  let abs;
  if (baseDir !== undefined && baseDir !== null && !p.isAbsolute(expanded)) {
    assertValidPath(baseDir, 'baseDir');
    abs = p.resolve(baseDir, expanded);
  } else {
    abs = p.resolve(expanded);
  }

  let cur = abs;
  const tail = [];
  while (true) {
    try {
      const real = realpathSync(cur);
      return tail.length === 0 ? real : p.join(real, ...tail.reverse());
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
      try {
        if (lstatSync(cur).isSymbolicLink()) throw new Error(`Dangling symlink: ${cur}`);
      } catch (lstatErr) {
        if (!lstatErr || lstatErr.code !== 'ENOENT') throw lstatErr;
      }
      const parent = p.dirname(cur);
      if (parent === cur) {
        if (platform !== process.platform) {
          return tail.length === 0 ? cur : p.join(cur, ...tail.reverse());
        }
        throw err;
      }
      tail.push(p.basename(cur));
      cur = parent;
    }
  }
}

export function isStudioBootstrapRescueActive({
  homeDir = homedir(),
  nowEpochSec = Date.now() / 1000,
  platform = process.platform,
} = {}) {
  try {
    if (!Number.isFinite(nowEpochSec)) return false;
    const p = pathModFor(platform);
    const rescueDir = p.join(homeDir, '.skill-family-studio');
    const rescueFile = p.join(rescueDir, 'bootstrap-rescue.json');
    const dirStat = lstatSync(rescueDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return false;
    const fileStat = lstatSync(rescueFile);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) return false;
    const data = JSON.parse(readFileSync(rescueFile, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
    let expiresAtSec = NaN;
    if (typeof data.expiresAtEpochSec === 'number' && Number.isFinite(data.expiresAtEpochSec)) {
      expiresAtSec = data.expiresAtEpochSec;
    } else if (typeof data.expiresAt === 'string' && data.expiresAt.trim().length > 0) {
      const parsedMs = Date.parse(data.expiresAt);
      if (Number.isFinite(parsedMs)) expiresAtSec = parsedMs / 1000;
    }
    const remaining = expiresAtSec - nowEpochSec;
    return Number.isFinite(remaining) && remaining > 0 && remaining <= MAX_RESCUE_WINDOW_SEC;
  } catch {
    return false;
  }
}

function isDangerousGitConfigFile(configPath) {
  const st = lstatSync(configPath);
  if (st.isSymbolicLink() || !st.isFile()) return true;
  return DANGEROUS_GIT_CONFIG_RE.test(readFileSync(configPath, 'utf8'));
}

export function hasDangerousGitConfig(cwdReal) {
  try {
    assertValidPath(cwdReal, 'cwdReal');
    let cur = cwdReal;
    while (true) {
      const gitEntry = path.join(cur, '.git');
      let st = null;
      try { st = lstatSync(gitEntry); } catch (err) { if (!err || err.code !== 'ENOENT') return true; }
      if (st) {
        if (st.isSymbolicLink()) return true;
        if (st.isDirectory()) return isDangerousGitConfigFile(path.join(gitEntry, 'config'));
        if (st.isFile()) {
          const m = readFileSync(gitEntry, 'utf8').match(/^gitdir:\s*(.+?)\s*$/im);
          if (!m) return true;
          const gitDir = path.resolve(cur, m[1]);
          const gdStat = lstatSync(gitDir);
          if (gdStat.isSymbolicLink() || !gdStat.isDirectory()) return true;
          let checked = false;
          const localCfg = path.join(gitDir, 'config');
          try {
            lstatSync(localCfg);
            if (isDangerousGitConfigFile(localCfg)) return true;
            checked = true;
          } catch (err) { if (!err || err.code !== 'ENOENT') return true; }
          const commonFile = path.join(gitDir, 'commondir');
          try {
            const cStat = lstatSync(commonFile);
            if (cStat.isSymbolicLink() || !cStat.isFile()) return true;
            const commonDir = path.resolve(gitDir, readFileSync(commonFile, 'utf8').trim());
            if (isDangerousGitConfigFile(path.join(commonDir, 'config'))) return true;
            checked = true;
          } catch (err) { if (!err || err.code !== 'ENOENT') return true; }
          return !checked;
        }
        return true;
      }
      const parent = path.dirname(cur);
      if (parent === cur) return false;
      cur = parent;
    }
  } catch {
    return true;
  }
}

const dequoteForScan = (cmd) => cmd.replace(/\\(.)/g, '$1').replace(/['"]/g, '');

function touchesImmutableInCommand(cmd) {
  for (const text of [cmd, dequoteForScan(cmd)]) {
    if (GUARD_MUTATE_RE.test(text) || AGENTS_REF_RE.test(text) || RESCUE_REF_RE.test(text) || APPROVAL_STUB_REF_RE.test(text)) return true;
  }
  return false;
}

function hasInheritedDangerousEnv(env) {
  if (!env || typeof env !== 'object') return false;
  return Object.entries(env).some(
    ([k, v]) => DANGEROUS_ENV_VARS.has(k.toUpperCase()) && v !== undefined && v !== null && String(v) !== '',
  );
}

function splitShellSegments(cmd) {
  const segments = [];
  let seg = [];
  let tok = '';
  let hasTok = false;
  let inSingle = false;
  let inDouble = false;

  const pushTok = () => { if (hasTok) { seg.push(tok); tok = ''; hasTok = false; } };
  const pushSeg = (req) => {
    pushTok();
    if (seg.length > 0) { segments.push(seg); seg = []; return true; }
    return !req;
  };

  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    const next = cmd[i + 1];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else tok += ch;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && next !== undefined) { tok += next; i += 1; continue; }
      if (ch === '"') { inDouble = false; continue; }
      if (ch === '`' || (ch === '$' && next === '(')) {
        return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Command substitution forbidden in double quotes' };
      }
      tok += ch;
      continue;
    }
    if (ch === '\\') {
      if (next === undefined) return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Trailing backslash' };
      tok += next; hasTok = true; i += 1; continue;
    }
    if (ch === "'") { inSingle = true; hasTok = true; continue; }
    if (ch === '"') { inDouble = true; hasTok = true; continue; }
    if (ch === '`' || (ch === '$' && next === '(')) {
      return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Command substitution forbidden' };
    }
    if (ch === '>' || (ch === '<' && next === '(')) {
      return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Shell redirection or process substitution forbidden' };
    }
    if (ch === '&') {
      if (next === '&') {
        if (!pushSeg(true)) return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Empty segment before &&' };
        i += 1; continue;
      }
      return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Background execution (&) forbidden' };
    }
    if (ch === '|') {
      if (!pushSeg(true)) return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Empty segment before |' };
      if (next === '|') i += 1;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') { pushSeg(false); continue; }
    if (ch === ' ' || ch === '\t') { pushTok(); continue; }
    tok += ch; hasTok = true;
  }
  if (inSingle || inDouble) return { error: 'UNSAFE_SHELL_OR_ENV', reason: 'Unclosed shell quote' };
  pushSeg(false);
  return { segments };
}

function isAllowedGitSegment(args, cwdReal, platform) {
  let hasNoPager = false;
  const gitDirs = [cwdReal];
  let idx = 0;
  while (idx < args.length && args[idx].startsWith('-')) {
    const flag = args[idx];
    if (flag === '--no-pager') { hasNoPager = true; idx += 1; }
    else if (flag === '-C') {
      if (idx + 1 >= args.length) return false;
      gitDirs.push(resolveNearestRealPath(args[idx + 1], cwdReal, platform));
      idx += 2;
    } else if (GIT_GLOBAL_SAFE_FLAGS.has(flag)) idx += 1;
    else return false;
  }
  if (!hasNoPager || idx >= args.length) return false;
  const subcmd = args[idx];
  const rest = args.slice(idx + 1);
  if (gitDirs.some((dir) => hasDangerousGitConfig(dir))) return false;
  if (subcmd === 'branch') {
    return rest.every((a) => GIT_BRANCH_ALLOWED_FLAGS.has(a) || /^-[arv]+$/.test(a));
  }
  if (!GIT_RO_SUBCMDS.has(subcmd)) return false;
  for (const a of rest) {
    if (a === '--') break;
    if (
      a === '-c' || a.startsWith('-c') || a === '--config-env' || a.startsWith('--config-env=') ||
      a === '--ext-diff' || a === '--textconv' || a === '--paginate' ||
      a === '--output' || a.startsWith('--output=') ||
      a === '--exec' || a.startsWith('--exec=') || a === '--exec-path' || a.startsWith('--exec-path=')
    ) return false;
  }
  return true;
}

function isAllowedSegment(tokens, { cwdReal, platform, allowExternalTests }) {
  if (tokens.length === 0) return false;
  const [cmd, ...args] = tokens;
  if (SIMPLE_RO_CMDS.has(cmd)) {
    return !args.some((a) => a === '--output' || a.startsWith('--output=') || a === '--in-place');
  }
  if (cmd === 'grep') return !args.some((a) => a === '--output' || a.startsWith('--output='));
  if (cmd === 'rg') {
    let hasNoConfig = false;
    for (const a of args) {
      if (a === '--') break;
      if (a === '--no-config') hasNoConfig = true;
      if (a === '--pre' || a.startsWith('--pre=') || a === '--pre-glob' || a.startsWith('--pre-glob=')) return false;
    }
    return hasNoConfig;
  }
  if (cmd === 'git') return isAllowedGitSegment(args, cwdReal, platform);
  if (cmd === 'artifact-graph') {
    return args.length > 0 && AG_RO_SUBCMDS.has(args[0]) && !args.includes('--apply') && !args.includes('--write');
  }
  if (cmd === 'skill-family-studio') {
    if (args.length === 0) return false;
    return STUDIO_RO_SUBCMDS.has(args[0]) || (args[0] === 'guard' && args[1] === 'status');
  }
  if (allowExternalTests) {
    if (cmd === 'node' && (args[0] === '--test' || args[0] === '--check')) {
      return !args.slice(1).some((a) => (
        NODE_FORBIDDEN_FLAGS.has(a) || [...NODE_FORBIDDEN_FLAGS].some((f) => f.startsWith('--') && a.startsWith(`${f}=`))
      ));
    }
    if (cmd === 'pnpm' && args[0] === 'test') return true;
    if (cmd === 'pnpm' && args[0] === 'run' && args[1] === 'check') return true;
  }
  return false;
}

function extractTargetPaths(payload, toolInput) {
  const keys = [
    'Path', 'path', 'file_path', 'filePath', 'TargetFile', 'targetFile',
    'target_file', 'AbsolutePath', 'absolutePath', 'notebook_path',
  ];
  const found = [];
  for (const src of [toolInput, payload]) {
    if (!src || typeof src !== 'object') continue;
    for (const k of keys) if (typeof src[k] === 'string' && src[k].length > 0) found.push(src[k]);
    for (const ak of ['paths', 'files']) {
      if (Array.isArray(src[ak])) {
        for (const item of src[ak]) if (typeof item === 'string' && item.length > 0) found.push(item);
      }
    }
  }
  return [...new Set(found)];
}

function extractCommandString(payload, toolInput) {
  for (const src of [toolInput, payload]) {
    if (!src || typeof src !== 'object') continue;
    for (const k of ['CommandLine', 'commandLine', 'command', 'cmd', 'Command', 'script']) {
      if (typeof src[k] === 'string') return src[k];
    }
  }
  return null;
}

function evaluateWriteTarget(rawTarget, ctx) {
  const { rootReal, homeReal, cwdReal, homeDir, nowEpochSec, platform, isStudioSession } = ctx;
  const p = pathModFor(platform);
  const targetReal = resolveNearestRealPath(rawTarget, cwdReal, platform);
  const agentsRoot = p.join(rootReal, '.agents');
  const rescueFile = p.join(homeReal, '.skill-family-studio', 'bootstrap-rescue.json');
  const approvalRuntimeRoot = p.join(homeReal, '.skill-family-studio', 'runtime');
  const approvalStubNames = new Set(['contract-relaxation-approvals.json', 'baseline-final-signoffs.json']);
  const targetBaseLower = p.basename(targetReal).toLowerCase();
  const rescueActive = isStudioBootstrapRescueActive({ homeDir, nowEpochSec, platform });
  const relForGuard = (() => {
    const normRootPre = normalizeForCompare(rootReal, platform);
    const normTargetPre = normalizeForCompare(targetReal, platform);
    if (normTargetPre === normRootPre) return '';
    return normTargetPre.slice(normRootPre.endsWith('/') ? normRootPre.length : normRootPre.length + 1);
  })();
  const preSegs = relForGuard ? relForGuard.split('/') : [];
  const studioWsNamePre = ['skill-family', 'studio', 'workspace'].join('-');
  const legacyStudioWorkspace =
    p.basename(normalizeForCompare(rootReal, platform)).toLowerCase() === studioWsNamePre ||
    (preSegs[0] && preSegs[0].toLowerCase() === studioWsNamePre);
  if (
    isPathEqualOrInside(targetReal, rescueFile, platform)
    || (isPathEqualOrInside(targetReal, approvalRuntimeRoot, platform) && approvalStubNames.has(targetBaseLower))
    || (isPathEqualOrInside(targetReal, agentsRoot, platform) && (isStudioSession || legacyStudioWorkspace || rescueActive))
  ) {
    return deny('IMMUTABLE_GUARD_OR_RESCUE_PATH', 'Writing to .agents, bootstrap-rescue.json, or approval stub paths under runtime is forbidden');
  }
  if (isStudioSession || !isPathEqualOrInside(targetReal, rootReal, platform)) return ALLOW;

  const normRoot = normalizeForCompare(rootReal, platform);
  const normTarget = normalizeForCompare(targetReal, platform);
  const rel = normTarget === normRoot ? '' : normTarget.slice(normRoot.endsWith('/') ? normRoot.length : normRoot.length + 1);
  const segs = rel ? rel.split('/') : [];

  if ((segs[0] && ALLOWED_INBOX_DIRS.has(segs[0])) || (segs[1] && ALLOWED_INBOX_DIRS.has(segs[1]))) return ALLOW;

  const studioWsName = ['skill-family', 'studio', 'workspace'].join('-');
  const hitsStudioWs =
    p.basename(normRoot).toLowerCase() === studioWsName ||
    (segs[0] && segs[0].toLowerCase() === studioWsName);
  if (hitsStudioWs && rescueActive) return ALLOW;

  const isProtectedAt = (offset) => (
    segs.length > offset &&
    (PROTECTED_TOP_DIRS.has(segs[offset]) || (segs.length === offset + 1 && PROTECTED_ROOT_FILES.has(segs[offset])))
  );
  if (isProtectedAt(0) || isProtectedAt(1)) {
    return deny('PROTECTED_REPO_PATH', 'External AI sessions cannot directly modify protected repository paths');
  }
  return ALLOW;
}

function extractProposedAgentsContent(toolInput, payload, existingText) {
  const sources = [toolInput, payload];
  const contentKeys = ['content', 'Content', 'text', 'Text', 'contents', 'Contents', 'file_content', 'fileContent', 'newContent', 'new_string', 'replacement', 'CodeContent', 'contentText'];
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    for (const key of contentKeys) {
      if (typeof src[key] === 'string') return src[key];
    }
    if (typeof src.old_string === 'string' && typeof src.new_string === 'string' && typeof existingText === 'string') {
      return existingText.replace(src.old_string, src.new_string);
    }
    if (typeof src.oldString === 'string' && typeof src.newString === 'string' && typeof existingText === 'string') {
      return existingText.replace(src.oldString, src.newString);
    }
  }
  return undefined;
}

function evaluateManagedAnchoredEvent({
  tool,
  payload,
  toolInput,
  anchorRoot,
  cwdReal,
  homeDir,
  runtimeBaseDir = null,
  runtimeDir = null,
  repoId = null,
  env,
  platform,
  nowEpochSec,
}) {
  const runtimePath = computeGuardRuntimeDir({ rootReal: anchorRoot, homeDir, runtimeBaseDir, runtimeDir });
  const auditFile = `${runtimePath}/guard-audit.jsonl`;
  const state = readGuardStateSync({ runtimeDir: runtimePath, anchorRoot });
  if (!state.readable) {
    return deny('GUARD_STATE_UNREADABLE', '护栏状态不可读，按 Fail-Closed 处理。');
  }
  if (state.enabled === false) {
    // 关闭状态由显式 OS 本人验真触发；仍保留 Immutable 路径底噪保护，其他写入按非受控处理
  }
  const mode = state.mode === 'observe' ? 'observe' : 'enforce';
  const activeRun = verifyActiveRunForGuard({
    runtimeDir: runtimePath,
    anchorRoot,
    expectedRepoId: repoId,
    env,
    nowMs: Math.round(nowEpochSec * 1000),
    platform,
  });
  const rescueWindow = readRescueWindowSync({
    runtimeDir: runtimePath,
    anchorRoot,
    nowMs: Math.round(nowEpochSec * 1000),
  });
  const helpers = { resolveNearestRealPath, normalizeForCompare, isPathEqualOrInside, deny };
  const repoIdForAudit = activeRun.record?.repoId || repoId || '';
  const recordAudit = (eventInput) => {
    try {
      appendGuardAuditEvent(auditFile, {
        repoId: repoIdForAudit,
        mode,
        ...eventInput,
      });
    } catch {
      // 审计写入失败不改变 observe 记账语义，但会由链体检暴露
    }
  };

  if (WRITE_TOOLS.has(tool)) {
    const targets = extractTargetPaths(payload, toolInput);
    if (targets.length === 0) return deny('GUARD_FAIL_CLOSED', 'Write tool missing target path');
    const existingAgentsText = readAgentsMdTextSafe(anchorRoot);
    const proposedAgentsText = extractProposedAgentsContent(toolInput, payload, existingAgentsText);
    const ctx = {
      anchorRoot,
      cwdReal,
      platform,
      mode,
      controlled: env?.SKILL_FAMILY_STUDIO_SESSION === '1' && activeRun.valid,
      activeRun,
      rescueWindow,
      existingAgentsText,
      proposedAgentsText,
    };
    let firstObserved = null;
    for (const rawTarget of targets) {
      const result = evaluateManagedWriteTarget({ rawTarget, toolInput, ctx, helpers });
      if (result.policyDecision === 'allow') {
        if (result.auditAllow) {
          recordAudit({
            event: result.event || 'CONTROLLED_WRITE_ALLOWED',
            decision: result.auditDecision || 'allow',
            targets: result.targets || [String(rawTarget)],
            reasonCode: null,
            enforced: false,
            sessionControlled: ctx.controlled,
            activeRunId: result.activeRunId || activeRun.record?.runId || null,
            ...(result.event === 'RESCUE_WINDOW_EDIT' ? { runId: activeRun.record?.runId || null } : {}),
          });
        }
        continue;
      }
      const violation = {
        repoId: repoIdForAudit,
        event: result.event || 'OUT_OF_SCOPE_WRITE',
        mode,
        decision: 'deny',
        targets: result.targets || [String(rawTarget)],
        reasonCode: result.code,
        reason: result.reason,
        enforced: mode === 'enforce',
        sessionControlled: ctx.controlled,
        activeRunId: activeRun.record?.runId || null,
        activeRunReason: result.activeRunReason || activeRun.reason || null,
      };
      recordAudit(violation);
      if (mode === 'enforce') return deny(result.code || 'OUT_OF_SCOPE_WRITE', result.reason || '受管仓策略拒绝写入。');
      if (!firstObserved) firstObserved = result;
    }
    if (firstObserved) {
      return {
        decision: 'allow',
        code: firstObserved.code || 'OUT_OF_SCOPE_WRITE',
        reason: firstObserved.reason || 'observe 模式仅记账不阻断。',
        mode: 'observe',
        observed: true,
        audited: true,
      };
    }
    return ALLOW;
  }

  if (CMD_TOOLS.has(tool)) {
    const cmd = extractCommandString(payload, toolInput);
    if (typeof cmd !== 'string' || cmd.trim().length === 0) return deny('GUARD_FAIL_CLOSED', 'Missing command string');
    const sealedHits = scanManagedCommandForSealedPaths(cmd, { anchorRoot, platform, helpers });
    if (touchesImmutableInCommand(cmd)) {
      const reason = 'Operating on .agents, bootstrap-rescue.json, or guard install/uninstall is forbidden';
      recordAudit({
        event: 'UNAUTHORIZED_PATH_WRITE',
        decision: 'deny',
        targets: sealedHits.length > 0 ? sealedHits : ['command:.agents'],
        reasonCode: 'IMMUTABLE_GUARD_OR_RESCUE_PATH',
        enforced: mode === 'enforce',
        sessionControlled: env?.SKILL_FAMILY_STUDIO_SESSION === '1' && activeRun.valid,
      });
      if (mode === 'enforce') return deny('IMMUTABLE_GUARD_OR_RESCUE_PATH', reason);
      return { decision: 'allow', code: 'IMMUTABLE_GUARD_OR_RESCUE_PATH', reason, mode: 'observe', observed: true, audited: true };
    }
    if (sealedHits.length > 0) {
      recordAudit({
        event: 'UNAUTHORIZED_PATH_WRITE',
        decision: 'deny',
        targets: sealedHits,
        reasonCode: 'SEALED_HOST_OR_RUNTIME_PATH_FORBIDDEN',
        enforced: mode === 'enforce',
        sessionControlled: env?.SKILL_FAMILY_STUDIO_SESSION === '1' && activeRun.valid,
      });
      if (mode === 'enforce') {
        return deny('SEALED_HOST_OR_RUNTIME_PATH_FORBIDDEN', '受管仓封死路径禁止通过命令访问或写入。');
      }
    }
    const dequoted = dequoteForScan(cmd);
    if (ENV_SPOOF_RE.test(cmd) || ENV_SPOOF_RE.test(dequoted)) {
      return deny('ENV_SPOOF_FORBIDDEN', 'Spoofing SKILL_FAMILY_STUDIO_SESSION is forbidden');
    }
    if (hasInheritedDangerousEnv(env) || DANGEROUS_ENV_INLINE_RE.test(cmd) || DANGEROUS_ENV_INLINE_RE.test(dequoted)) {
      return deny('UNSAFE_SHELL_OR_ENV', 'Dangerous git/ripgrep/editor/pager environment variable detected');
    }
    const controlled = env?.SKILL_FAMILY_STUDIO_SESSION === '1' && activeRun.valid;
    if (controlled) return ALLOW;
    const parsed = splitShellSegments(cmd);
    if (parsed.error) return deny(parsed.error, parsed.reason);
    if (parsed.segments.length === 0) return deny('COMMAND_NOT_IN_READONLY_ALLOWLIST', 'Empty command');
    for (const tokens of parsed.segments) {
      if (!isAllowedSegment(tokens, { cwdReal, platform, allowExternalTests: false })) {
        recordAudit({
          event: 'OUT_OF_SCOPE_COMMAND',
          decision: 'deny',
          targets: [String(tokens[0] || 'command')],
          reasonCode: 'COMMAND_NOT_IN_READONLY_ALLOWLIST',
          enforced: mode === 'enforce',
          sessionControlled: false,
        });
        if (mode === 'enforce') {
          return deny('COMMAND_NOT_IN_READONLY_ALLOWLIST', `Command segment not in readonly allowlist: ${tokens[0]}`);
        }
        return {
          decision: 'allow',
          code: 'COMMAND_NOT_IN_READONLY_ALLOWLIST',
          reason: `observe 模式仅记录未授权命令：${tokens[0]}`,
          mode: 'observe',
          observed: true,
          audited: true,
        };
      }
    }
    return ALLOW;
  }

  return ALLOW;
}

export function evaluatePreToolUseEvent(
  payload,
  {
    rootPrefix,
    homeDir = homedir(),
    env = process.env,
    platform = process.platform,
    nowEpochSec = Date.now() / 1000,
    allowExternalTests = false,
    runtimeBaseDir = null,
    runtimeDir = null,
    repoId = null,
  } = {},
) {
  try {
    if (!payload || typeof payload !== 'object') return deny('GUARD_FAIL_CLOSED', 'Invalid hook payload');
    const rawTool = payload.tool_name ?? payload.toolName ?? payload.tool ?? payload.name;
    if (typeof rawTool !== 'string' || rawTool.trim().length === 0) return deny('GUARD_FAIL_CLOSED', 'Missing tool name');
    const tool = rawTool.trim().toLowerCase();
    const toolInput = payload.tool_input ?? payload.toolInput ?? payload.input ?? payload.args ?? payload.arguments ?? {};
    const effectiveRoot = rootPrefix ?? env?.STUDIO_GUARD_ROOT ?? payload.cwd ?? process.cwd();
    const rootReal = resolveNearestRealPath(effectiveRoot, undefined, platform);
    const homeReal = resolveNearestRealPath(homeDir, undefined, platform);
    const cwdReal = resolveNearestRealPath(payload.cwd ?? payload.workingDirectory ?? toolInput?.cwd ?? rootReal, rootReal, platform);
    const anchorFound = findManagedRepoAnchor(rootReal, platform);
    if (anchorFound) {
      let anchorRoot = anchorFound;
      try { anchorRoot = resolveNearestRealPath(anchorFound, undefined, platform); } catch {}
      return evaluateManagedAnchoredEvent({
        tool,
        payload,
        toolInput,
        anchorRoot,
        cwdReal,
        homeDir,
        runtimeBaseDir,
        runtimeDir,
        repoId,
        env,
        platform,
        nowEpochSec,
      });
    }
    const isStudioSession = env?.SKILL_FAMILY_STUDIO_SESSION === '1';

    if (WRITE_TOOLS.has(tool)) {
      const targets = extractTargetPaths(payload, toolInput);
      if (targets.length === 0) return deny('GUARD_FAIL_CLOSED', 'Write tool missing target path');
      for (const rawTarget of targets) {
        const res = evaluateWriteTarget(rawTarget, { rootReal, homeReal, cwdReal, homeDir, nowEpochSec, platform, isStudioSession });
        if (res.decision !== 'allow') return res;
      }
      return ALLOW;
    }

    if (CMD_TOOLS.has(tool)) {
      const cmd = extractCommandString(payload, toolInput);
      if (typeof cmd !== 'string' || cmd.trim().length === 0) return deny('GUARD_FAIL_CLOSED', 'Missing command string');
      if (touchesImmutableInCommand(cmd)) {
        return deny('IMMUTABLE_GUARD_OR_RESCUE_PATH', 'Operating on .agents, bootstrap-rescue.json, or guard install/uninstall is forbidden');
      }
      if (isStudioSession) return ALLOW;

      const dequoted = dequoteForScan(cmd);
      if (ENV_SPOOF_RE.test(cmd) || ENV_SPOOF_RE.test(dequoted)) {
        return deny('ENV_SPOOF_FORBIDDEN', 'Spoofing SKILL_FAMILY_STUDIO_SESSION is forbidden');
      }
      if (hasInheritedDangerousEnv(env) || DANGEROUS_ENV_INLINE_RE.test(cmd) || DANGEROUS_ENV_INLINE_RE.test(dequoted)) {
        return deny('UNSAFE_SHELL_OR_ENV', 'Dangerous git/ripgrep/editor/pager environment variable detected');
      }
      const parsed = splitShellSegments(cmd);
      if (parsed.error) return deny(parsed.error, parsed.reason);
      if (parsed.segments.length === 0) return deny('COMMAND_NOT_IN_READONLY_ALLOWLIST', 'Empty command');
      for (const tokens of parsed.segments) {
        if (!isAllowedSegment(tokens, { cwdReal, platform, allowExternalTests })) {
          return deny('COMMAND_NOT_IN_READONLY_ALLOWLIST', `Command segment not in readonly allowlist: ${tokens[0]}`);
        }
      }
      return ALLOW;
    }

    return ALLOW;
  } catch (err) {
    return deny('GUARD_FAIL_CLOSED', `Guard fail-closed: ${err?.message || 'unexpected error'}`);
  }
}

async function runCli() {
  let rootPrefix = process.env.STUDIO_GUARD_ROOT;
  for (let i = 2; i < process.argv.length; i += 1) {
    if (process.argv[i] === '--root' && i + 1 < process.argv.length) {
      rootPrefix = process.argv[i + 1];
      i += 1;
    }
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let result;
  try {
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8').trim());
    result = evaluatePreToolUseEvent(payload, { rootPrefix });
  } catch (err) {
    result = deny('GUARD_FAIL_CLOSED', `Invalid stdin JSON: ${err?.message || 'parse error'}`);
  }
  process.stdout.write(`${JSON.stringify({ decision: result.decision, reason: result.reason ?? '' })}\n`);
  process.exitCode = 0;
}

let isDirectMain = false;
try {
  if (process.argv[1]) {
    isDirectMain = normalizeForCompare(resolveNearestRealPath(fileURLToPath(import.meta.url))) ===
      normalizeForCompare(resolveNearestRealPath(process.argv[1]));
  }
} catch {
  isDirectMain = false;
}
if (isDirectMain) runCli();
