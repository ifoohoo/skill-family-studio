// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// 仓库根 AGENTS.md 双操作者受管块：静态模板、专用短周期互斥锁、原子替换与块外逐字节保真。

import { randomBytes } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  AGENTS_MANAGED_BLOCK_UPDATE_ACTION,
  STUDIO_GUARD_ACTOR,
  appendGuardAuditEvent,
  sha256Hex,
} from './guard-audit-chain.mjs';

export const AGENTS_MD_FILE_NAME = 'AGENTS.md';
export const AGENTS_MD_BEGIN_MARKER = '<!-- BEGIN SKILL-FAMILY-STUDIO MANAGED BLOCK -->';
export const AGENTS_MD_END_MARKER = '<!-- END SKILL-FAMILY-STUDIO MANAGED BLOCK -->';
export const AGENTS_MD_BLOCK_BEGIN = AGENTS_MD_BEGIN_MARKER;
export const AGENTS_MD_BLOCK_END = AGENTS_MD_END_MARKER;
export const AGENTS_MD_BLOCK_BEGIN_MARKER = AGENTS_MD_BEGIN_MARKER;
export const AGENTS_MD_BLOCK_END_MARKER = AGENTS_MD_END_MARKER;

export const AGENTS_MD_MANAGED_BLOCK = [
  AGENTS_MD_BEGIN_MARKER,
  '## 工作流防绕过保护（Skill Family Studio 托管）',
  '',
  '- 本受管块由 Skill Family Studio 本地服务端统一安装、开启或修复，请勿手工改写块内字节。',
  '- 受控 CLI 会话仅可修改本受管块以外的仓库根 `AGENTS.md` 正文，且必须保持本块逐字节不变。',
  '- 关闭保护需在 Studio 中完成操作系统本人验真，本块不提供任何跳过开关。',
  AGENTS_MD_END_MARKER,
].join('\n');

export const AGENTS_MD_MANAGED_BLOCK_TEMPLATE = AGENTS_MD_MANAGED_BLOCK;
export const AGENTS_MD_LOCK_FILE_NAME = 'agents-md.lock';

const inProcessLockChains = new Map();

export function renderAgentsMdManagedBlock() {
  return AGENTS_MD_MANAGED_BLOCK;
}

export function getAgentsMdManagedBlockTemplate() {
  return AGENTS_MD_MANAGED_BLOCK;
}

export function resolveAgentsMdPath(rootReal) {
  return join(resolve(String(rootReal || '.')), AGENTS_MD_FILE_NAME);
}

export function resolveAgentsMdLockPath({ rootReal = null, runtimeDir = null } = {}) {
  if (runtimeDir) return join(resolve(String(runtimeDir)), AGENTS_MD_LOCK_FILE_NAME);
  const base = resolve(String(rootReal || '.'));
  return join(base, '.skill-family-studio', AGENTS_MD_LOCK_FILE_NAME);
}

function findAllIndexes(text, needle) {
  const indexes = [];
  let from = 0;
  while (from <= text.length) {
    const idx = text.indexOf(needle, from);
    if (idx === -1) break;
    indexes.push(idx);
    from = idx + needle.length;
  }
  return indexes;
}

/**
 * 解析 AGENTS.md 受管块边界；单侧、重复、顺序颠倒、嵌套等一律返回 invalid（Fail-Closed）。
 */
export function parseAgentsMdManagedBlock(input) {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : String(input ?? '');
  const begins = findAllIndexes(text, AGENTS_MD_BEGIN_MARKER);
  const ends = findAllIndexes(text, AGENTS_MD_END_MARKER);
  if (begins.length === 0 && ends.length === 0) {
    return {
      status: 'none',
      valid: false,
      hasManagedBlock: false,
      blockStart: null,
      blockEnd: null,
      blockText: null,
      beforeText: text,
      afterText: '',
      outsideText: text,
      reason: null,
    };
  }
  if (begins.length === 0 && ends.length > 0) {
    return { status: 'invalid', valid: false, reason: 'UNMATCHED_END', begins, ends };
  }
  if (begins.length > 0 && ends.length === 0) {
    return { status: 'invalid', valid: false, reason: 'UNMATCHED_BEGIN', begins, ends };
  }
  if (begins.length > 1 || ends.length > 1) {
    return { status: 'invalid', valid: false, reason: 'DUPLICATE_MARKERS', begins, ends };
  }
  if (ends[0] < begins[0]) {
    return { status: 'invalid', valid: false, reason: 'REVERSED_MARKERS', begins, ends };
  }
  const blockStart = begins[0];
  const blockEnd = ends[0] + AGENTS_MD_END_MARKER.length;
  // 嵌套检查：块内不得再次出现任一边界标记（由 indexOf 已保证唯一，此处做防御性复核）
  const inside = text.slice(blockStart, blockEnd);
  if (
    inside.indexOf(AGENTS_MD_BEGIN_MARKER, AGENTS_MD_BEGIN_MARKER.length) !== -1
    || inside.indexOf(AGENTS_MD_END_MARKER) !== inside.length - AGENTS_MD_END_MARKER.length
  ) {
    return { status: 'invalid', valid: false, reason: 'NESTED_MARKERS', begins, ends };
  }
  const beforeText = text.slice(0, blockStart);
  const afterText = text.slice(blockEnd);
  return {
    status: 'valid',
    valid: true,
    hasManagedBlock: true,
    blockStart,
    blockEnd,
    blockText: text.slice(blockStart, blockEnd),
    beforeText,
    afterText,
    outsideText: `${beforeText}${afterText}`,
    blockStartOffset: blockStart,
    blockEndOffset: blockEnd,
    reason: null,
  };
}

function stripOneTrailingNewlineBuffer(buf) {
  if (buf.length >= 2 && buf[buf.length - 2] === 0x0d && buf[buf.length - 1] === 0x0a) {
    return buf.subarray(0, buf.length - 2);
  }
  if (buf.length >= 1 && buf[buf.length - 1] === 0x0a) {
    return buf.subarray(0, buf.length - 1);
  }
  return buf;
}

/**
 * 块外正文摘要：按原始字节计算，并把紧邻块边界的单个分隔换行视为框架分隔符归一化，
 * 使“无块文件 EOF 后追加受管块”与“既有受管块仅替换块内”两类授权更新前后摘要相等。
 */
export function computeOutsideBlockHash(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input ?? ''), 'utf8');
  const parsed = parseAgentsMdManagedBlock(buf);
  if (parsed.status === 'valid') {
    const beforeBuf = Buffer.from(parsed.beforeText, 'utf8');
    const afterBuf = Buffer.from(parsed.afterText, 'utf8');
    const normalizedBefore = stripOneTrailingNewlineBuffer(beforeBuf);
    const normalizedAfter = stripOneTrailingNewlineBuffer(afterBuf);
    return sha256Hex(Buffer.concat([normalizedBefore, normalizedAfter]));
  }
  return sha256Hex(stripOneTrailingNewlineBuffer(buf));
}

export function outsideBlockHashBeforeEqualsAfter(beforeInput, afterInput) {
  return computeOutsideBlockHash(beforeInput) === computeOutsideBlockHash(afterInput);
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function createLockFileExclusive(lockPath, payload) {
  mkdirSync(dirname(lockPath), { recursive: true });
  let fd = null;
  try {
    fd = openSync(lockPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    writeSync(fd, `${JSON.stringify(payload, null, 2)}\n`);
    try { fsyncSync(fd); } catch {}
    closeSync(fd);
    fd = null;
    return true;
  } catch (err) {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
    if (err?.code === 'EEXIST') return false;
    throw err;
  }
}

function readLockPayload(lockPath) {
  try {
    const raw = readFileSync(lockPath, 'utf8');
    try {
      return { exists: true, raw, parsed: JSON.parse(raw), parseError: null };
    } catch (err) {
      return { exists: true, raw, parsed: null, parseError: err?.message || 'INVALID_JSON' };
    }
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, raw: null, parsed: null, parseError: null };
    return { exists: true, raw: null, parsed: null, parseError: err?.message || 'READ_FAILED' };
  }
}

/**
 * 专用短周期 AGENTS.md 互斥锁（独立锁文件，严禁复用长周期执行互斥）。
 * 读、校验、同目录临时文件原子写、释放全程在锁内完成，不留 TOCTOU 窗口。
 */
export function acquireAgentsMdLockSync(lockPath, {
  timeoutMs = 5000,
  purpose = 'agents-md',
  pid = process.pid,
  pollIntervalMs = 10,
} = {}) {
  const deadline = Date.now() + Math.max(50, Number(timeoutMs) || 5000);
  const lockToken = randomBytes(12).toString('hex');
  const payload = {
    schemaVersion: 1,
    purpose,
    pid,
    processStartedAt: new Date().toISOString(),
    lockToken,
    acquiredAt: new Date().toISOString(),
  };
  while (true) {
    if (createLockFileExclusive(lockPath, payload)) {
      return {
        acquired: true,
        path: lockPath,
        lockToken,
        release: () => {
          try {
            const cur = readLockPayload(lockPath);
            if (cur.exists && cur.parsed && cur.parsed.lockToken === lockToken && cur.parsed.pid === pid) {
              unlinkSync(lockPath);
              return true;
            }
          } catch {}
          return false;
        },
      };
    }
    const current = readLockPayload(lockPath);
    if (current.exists && current.parsed && !processAlive(current.parsed.pid)) {
      try { unlinkSync(lockPath); } catch {}
      continue;
    }
    if (current.exists && current.parseError) {
      // 损坏锁文件不可信：仍不能抢占存活锁；仅当文件不存在竞态时重试
      if (Date.now() >= deadline) {
        throw Object.assign(new Error('AGENTS.md 专用互斥锁文件损坏，拒绝跳过互斥写入。'), {
          code: 'AGENTS_MD_LOCK_CORRUPT',
        });
      }
    }
    if (Date.now() >= deadline) {
      throw Object.assign(new Error('AGENTS.md 专用互斥锁获取超时。'), {
        code: 'AGENTS_MD_LOCK_TIMEOUT',
      });
    }
    const waitUntil = Math.min(deadline, Date.now() + pollIntervalMs);
    while (Date.now() < waitUntil) {
      // busy-ish but ultra short critical section; avoid async dependency in sync API
    }
  }
}

export async function withAgentsMdLock(lockPath, fn, opts = {}) {
  if (typeof fn !== 'function') throw new TypeError('withAgentsMdLock requires a callback');
  const key = resolve(String(lockPath));
  const prev = inProcessLockChains.get(key) || Promise.resolve();
  let releaseChain;
  const gate = new Promise((r) => { releaseChain = r; });
  const next = prev.then(() => gate, () => gate);
  inProcessLockChains.set(key, next);
  await prev;
  let lock = null;
  try {
    lock = acquireAgentsMdLockSync(key, opts);
    return await fn(lock);
  } finally {
    try { lock?.release?.(); } catch {}
    releaseChain();
    if (inProcessLockChains.get(key) === next) inProcessLockChains.delete(key);
  }
}

export const acquireAgentsMdLock = acquireAgentsMdLockSync;

function writeFileAtomicSameDirSync(filePath, buffer, { mode = 0o644 } = {}) {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`AGENTS.md 禁止为符号链接：${filePath}`), { code: 'SYMLINK_FORBIDDEN' });
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const tmpPath = join(dir, `.${AGENTS_MD_FILE_NAME}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fd = null;
  try {
    fd = openSync(tmpPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, mode);
    let offset = 0;
    while (offset < buffer.length) {
      const written = writeSync(fd, buffer, offset, buffer.length - offset);
      offset += written;
    }
    try { fsyncSync(fd); } catch {}
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(tmpPath); } catch {}
    throw err;
  }
}

function readAgentsMdStrict(rootReal) {
  const filePath = resolveAgentsMdPath(rootReal);
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink()) {
      throw Object.assign(new Error(`AGENTS.md 禁止为符号链接：${filePath}`), { code: 'SYMLINK_FORBIDDEN' });
    }
    if (!st.isFile()) {
      throw Object.assign(new Error(`AGENTS.md 不是普通文件：${filePath}`), { code: 'AGENTS_MD_NOT_FILE' });
    }
    return { exists: true, filePath, rawBuffer: readFileSync(filePath), text: readFileSync(filePath, 'utf8') };
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, filePath, rawBuffer: null, text: null };
    }
    throw err;
  }
}

function emitManagedBlockAudit(auditFile, event) {
  if (!auditFile) return null;
  try {
    return appendGuardAuditEvent(auditFile, event);
  } catch {
    return null;
  }
}

/**
 * Studio 本地服务端操作者：仅操作受管块，块外正文逐字节不变；无块时仅在 EOF 后追加。
 */
export function tryUpdateAgentsMdManagedBlockForStudio({
  rootReal,
  runtimeDir = null,
  lockPath = null,
  repoId = '',
  newBlock = AGENTS_MD_MANAGED_BLOCK,
  auditFile = null,
  actor = STUDIO_GUARD_ACTOR,
  action = AGENTS_MANAGED_BLOCK_UPDATE_ACTION,
  timeoutMs = 5000,
} = {}) {
  const rootAbs = resolve(String(rootReal || '.'));
  const effectiveLockPath = lockPath || resolveAgentsMdLockPath({ rootReal: rootAbs, runtimeDir });
  const effectiveAuditFile = auditFile || (runtimeDir ? join(resolve(String(runtimeDir)), 'guard-audit.jsonl') : null);
  const lock = acquireAgentsMdLockSync(effectiveLockPath, { timeoutMs, purpose: 'studio-managed-block' });
  try {
    const current = readAgentsMdStrict(rootAbs);
    const beforeBuf = current.exists ? current.rawBuffer : Buffer.alloc(0);
    const beforeText = current.exists ? current.text : '';
    const parsed = parseAgentsMdManagedBlock(beforeText);
    if (parsed.status === 'invalid') {
      emitManagedBlockAudit(effectiveAuditFile, {
        repoId,
        event: 'AGENTS_MD_BLOCK_WRITE_REFUSED',
        mode: 'observe',
        decision: 'deny',
        targets: [AGENTS_MD_FILE_NAME],
        reasonCode: parsed.reason || 'INVALID_BOUNDARIES',
        operator: 'studio-server',
      });
      return {
        ok: false,
        code: 'AGENTS_MD_BLOCK_INVALID',
        reason: parsed.reason || 'INVALID_BOUNDARIES',
        error: 'AGENTS.md 受管块边界残缺、重复或顺序错误，已拒绝写入并保留原文件。',
      };
    }
    const block = String(newBlock ?? AGENTS_MD_MANAGED_BLOCK);
    let nextText;
    if (parsed.status === 'none') {
      if (!current.exists) {
        nextText = `${block}${block.endsWith('\n') ? '' : '\n'}`;
      } else {
        const existingText = beforeText;
        const separator = existingText.length > 0 && !existingText.endsWith('\n') ? '\n' : '';
        nextText = `${existingText}${separator}${block}${block.endsWith('\n') ? '' : '\n'}`;
      }
    } else {
      nextText = `${parsed.beforeText}${block}${parsed.afterText}`;
    }
    const nextBuf = Buffer.from(nextText, 'utf8');
    // 复核无块追加时既有字节必须逐字节保留为前缀
    if (parsed.status === 'none' && current.exists) {
      const prefix = beforeBuf;
      if (!nextBuf.subarray(0, prefix.length).equals(prefix)) {
        return {
          ok: false,
          code: 'AGENTS_MD_OUTSIDE_BLOCK_CHANGED',
          error: '追加受管块时既有正文必须逐字节保留，已拒绝写入。',
        };
      }
    }
    if (parsed.status === 'valid') {
      const nextBefore = Buffer.from(parsed.beforeText, 'utf8');
      const nextAfter = Buffer.from(parsed.afterText, 'utf8');
      if (!nextBuf.subarray(0, nextBefore.length).equals(nextBefore)) {
        return { ok: false, code: 'AGENTS_MD_OUTSIDE_BLOCK_CHANGED', error: '块外正文必须逐字节保持不变。' };
      }
    }
    const outsideHashBefore = computeOutsideBlockHash(beforeBuf);
    const outsideHashAfter = computeOutsideBlockHash(nextBuf);
    if (outsideHashBefore !== outsideHashAfter) {
      return {
        ok: false,
        code: 'AGENTS_MD_OUTSIDE_BLOCK_HASH_MISMATCH',
        outsideBlockHashBefore: outsideHashBefore,
        outsideBlockHashAfter: outsideHashAfter,
        error: '块外正文摘要前后不一致，已拒绝写入以保护既有正文。',
      };
    }
    writeFileAtomicSameDirSync(current.filePath, nextBuf);
    const auditResult = emitManagedBlockAudit(effectiveAuditFile, {
      repoId,
      event: 'MANAGED_BLOCK_AUTHORIZED_UPDATE',
      mode: 'observe',
      decision: 'allow',
      targets: [AGENTS_MD_FILE_NAME],
      actor,
      action,
      outsideBlockHashBefore: outsideHashBefore,
      outsideBlockHashAfter: outsideHashAfter,
      operator: 'studio-server',
      createdFile: !current.exists,
      appendedBlock: parsed.status === 'none',
    });
    return {
      ok: true,
      code: 'AGENTS_MD_MANAGED_BLOCK_UPDATED',
      filePath: current.filePath,
      outsideBlockHashBefore: outsideHashBefore,
      outsideBlockHashAfter: outsideHashAfter,
      auditHash: auditResult?.hash || null,
      mode: current.exists && parsed.status === 'none' ? 'appended' : current.exists ? 'replaced' : 'created',
    };
  } finally {
    try { lock.release(); } catch {}
  }
}

export function updateAgentsMdManagedBlockForStudio(input = {}) {
  const result = tryUpdateAgentsMdManagedBlockForStudio(input);
  if (!result.ok) {
    const err = new Error(result.error || 'AGENTS.md 受管块写入失败');
    err.code = result.code || 'AGENTS_MD_BLOCK_WRITE_FAILED';
    err.result = result;
    throw err;
  }
  return result;
}

export function validateControlledCliAgentsMdWrite({ existingText, proposedText } = {}) {
  const current = parseAgentsMdManagedBlock(existingText ?? '');
  if (current.status === 'invalid') {
    return { ok: false, code: 'AGENTS_MD_BLOCK_INVALID', reason: current.reason };
  }
  if (proposedText === undefined || proposedText === null) {
    return { ok: true, code: 'CONTENT_UNSPECIFIED', parse: current };
  }
  const proposed = parseAgentsMdManagedBlock(proposedText);
  if (current.status === 'none') {
    if (proposed.status !== 'none') {
      return {
        ok: false,
        code: 'AGENTS_MD_MANAGED_BLOCK_CREATION_FORBIDDEN',
        reason: '受控 CLI 会话不得创建或改写受管块边界。',
      };
    }
    return { ok: true, code: 'OUTSIDE_ONLY', parse: current, proposedParse: proposed };
  }
  if (proposed.status !== 'valid') {
    return {
      ok: false,
      code: proposed.status === 'invalid' ? 'AGENTS_MD_BLOCK_INVALID' : 'AGENTS_MD_MANAGED_BLOCK_REMOVED',
      reason: proposed.reason || '受控 CLI 会话必须保持受管块边界逐字节不变。',
    };
  }
  if (proposed.blockText !== current.blockText) {
    return {
      ok: false,
      code: 'AGENTS_MD_MANAGED_BLOCK_MODIFIED',
      reason: '受控 CLI 会话修改了受管块内任一字节、边界、空白或换行，已拒绝。',
    };
  }
  const existingStr = String(existingText ?? '');
  const proposedStr = String(proposedText ?? '');
  const trailingNewlineLen = (text, idx) => {
    if (text.startsWith('\r\n', idx)) return 2;
    if (text[idx] === '\n' || text[idx] === '\r') return 1;
    return 0;
  };
  const existingTrail = existingStr.slice(
    current.blockEnd,
    current.blockEnd + trailingNewlineLen(existingStr, current.blockEnd),
  );
  const proposedTrail = proposedStr.slice(
    proposed.blockEnd,
    proposed.blockEnd + trailingNewlineLen(proposedStr, proposed.blockEnd),
  );
  const existingBeforeChar = current.blockStart > 0 ? existingStr[current.blockStart - 1] : '';
  const proposedBeforeChar = proposed.blockStart > 0 ? proposedStr[proposed.blockStart - 1] : '';
  if (existingTrail !== proposedTrail || existingBeforeChar !== proposedBeforeChar) {
    return {
      ok: false,
      code: 'AGENTS_MD_MANAGED_BLOCK_BOUNDARY_MODIFIED',
      reason: '受控 CLI 会话修改了受管块边界相邻的空白或换行，已拒绝。',
    };
  }
  return { ok: true, code: 'OUTSIDE_ONLY', parse: current, proposedParse: proposed };
}

/**
 * 受控 CLI 操作者写 AGENTS.md：共用同一专用短周期互斥锁完成读-校验-同目录临时文件原子写-释放，
 * 仅允许修改受管块以外正文，受管块逐字节不变。
 */
export async function applyControlledCliAgentsMdWrite({
  rootReal,
  runtimeDir = null,
  lockPath = null,
  repoId = '',
  runId = null,
  content = null,
  transform = null,
  auditFile = null,
  timeoutMs = 5000,
} = {}) {
  const rootAbs = resolve(String(rootReal || '.'));
  const effectiveLockPath = lockPath || resolveAgentsMdLockPath({ rootReal: rootAbs, runtimeDir });
  const effectiveAuditFile = auditFile || (runtimeDir ? join(resolve(String(runtimeDir)), 'guard-audit.jsonl') : null);
  return await withAgentsMdLock(effectiveLockPath, async () => {
    const current = readAgentsMdStrict(rootAbs);
    if (!current.exists) {
      throw Object.assign(new Error('仓库根 AGENTS.md 不存在，请先由 Studio 服务端安装受管块。'), {
        code: 'AGENTS_MD_MISSING',
      });
    }
    const proposedText = typeof transform === 'function'
      ? String(await transform(current.text))
      : String(content ?? current.text);
    const validation = validateControlledCliAgentsMdWrite({
      existingText: current.text,
      proposedText,
    });
    if (!validation.ok) {
      emitManagedBlockAudit(effectiveAuditFile, {
        repoId,
        event: 'AGENTS_MD_CLI_WRITE_REFUSED',
        mode: 'observe',
        decision: 'deny',
        targets: [AGENTS_MD_FILE_NAME],
        reasonCode: validation.code,
        runId,
        operator: 'controlled-cli',
      });
      const err = new Error(validation.reason || '受控 CLI 修改 AGENTS.md 受管块被拒绝');
      err.code = validation.code;
      err.statusCode = 403;
      throw err;
    }
    writeFileAtomicSameDirSync(current.filePath, Buffer.from(proposedText, 'utf8'));
    emitManagedBlockAudit(effectiveAuditFile, {
      repoId,
      event: 'AGENTS_MD_CLI_WRITE_AUTHORIZED',
      mode: 'observe',
      decision: 'allow',
      targets: [AGENTS_MD_FILE_NAME],
      runId,
      operator: 'controlled-cli',
      blockPreserved: validation.parse.status === 'valid',
      blockHash: validation.parse.blockText ? sha256Hex(Buffer.from(validation.parse.blockText, 'utf8')) : null,
    });
    return { ok: true, code: 'AGENTS_MD_OUTSIDE_BLOCK_UPDATED', content: proposedText };
  }, { timeoutMs, purpose: 'controlled-cli' });
}

export const readAgentsMdForGuard = readAgentsMdStrict;
export const writeAgentsMdAtomicSameDir = writeFileAtomicSameDirSync;
export const AGENTS_MD_MANAGED_BLOCK_ACTION = AGENTS_MANAGED_BLOCK_UPDATE_ACTION;
export { STUDIO_GUARD_ACTOR, AGENTS_MANAGED_BLOCK_UPDATE_ACTION };

export const updateAgentsMdManagedBlock = updateAgentsMdManagedBlockForStudio;
export const applyStudioManagedBlockUpdate = tryUpdateAgentsMdManagedBlockForStudio;
export const writeControlledCliAgentsMd = applyControlledCliAgentsMdWrite;
export const validateAgentsMdControlledWrite = validateControlledCliAgentsMdWrite;
