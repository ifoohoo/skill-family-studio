// @requirement REQ-STUDIO-028
// @spec SPEC-STUDIO-FULL-LIFECYCLE-CLOSURE-20261214
// 执行事务只读有界前像/现像内容级 Diff 模块（纯 JS 有界 LCS，零外部 git 依赖，全态校验与软链接拒止）。

import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertSafePathWithinBase, resolveStudioRuntimeLayout } from '../runtime-store.mjs';

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function isSafeRelativePath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || rel.startsWith('/') || rel.startsWith('\\')) {
    return false;
  }
  const segs = rel.split('/');
  return segs.every(seg => seg.length > 0 && seg !== '.' && seg !== '..');
}

const TXN_ID_RE = /^[A-Za-z0-9._-]{4,120}$/;
const MAX_DIFF_FILE_BYTES = 256 * 1024;
const MAX_LCS_CELLS = 400_000;
const MAX_DIFF_LINES = 160;
const MAX_DIFF_TEXT_BYTES = 24 * 1024;
const CONTEXT_LINES = 3;

function makeDiffErr(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function isWithin(baseDir, targetPath) {
  const rel = relative(baseDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function hasBinaryNul(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  const probeLen = Math.min(buf.length, 8192);
  for (let i = 0; i < probeLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function splitLines(text) {
  if (!text) return [];
  const normalized = String(text).replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

async function readNoSymlinkFile(baseReal, relPath) {
  const segs = relPath.split('/').filter(Boolean);
  let cur = baseReal;
  for (const seg of segs) {
    cur = join(cur, seg);
    let st;
    try {
      st = await lstat(cur);
    } catch (err) {
      if (err?.code === 'ENOENT') return { exists: false, symlink: false, buffer: null };
      throw err;
    }
    if (st.isSymbolicLink()) return { exists: true, symlink: true, buffer: null };
  }
  const finalReal = await realpath(cur);
  if (!isWithin(baseReal, finalReal)) return { exists: true, symlink: true, buffer: null };
  const st = await lstat(finalReal);
  if (!st.isFile()) return { exists: true, symlink: true, buffer: null };
  if (st.size > MAX_DIFF_FILE_BYTES) {
    return { exists: true, symlink: false, tooLarge: true, size: st.size, buffer: null };
  }
  const buffer = await readFile(finalReal);
  return { exists: true, symlink: false, tooLarge: false, size: buffer.length, buffer };
}

function computeBoundedUnifiedDiff(beforeText, afterText) {
  const a = splitLines(beforeText);
  const b = splitLines(afterText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < (a.length - prefix)
    && suffix < (b.length - prefix)
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  if (aMid.length === 0 && bMid.length === 0) {
    return { lines: [], addedLines: 0, removedLines: 0, truncated: false, omittedReason: null };
  }

  if (aMid.length * bMid.length > MAX_LCS_CELLS) {
    return {
      lines: [],
      addedLines: bMid.length,
      removedLines: aMid.length,
      truncated: true,
      omittedReason: 'diff_complexity_exceeded',
    };
  }

  const n = aMid.length;
  const m = bMid.length;
  const dp = new Int32Array((n + 1) * (m + 1));
  const stride = m + 1;
  for (let i = n - 1; i >= 0; i -= 1) {
    const rowOff = i * stride;
    const nextRowOff = (i + 1) * stride;
    for (let j = m - 1; j >= 0; j -= 1) {
      if (aMid[i] === bMid[j]) {
        dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
      } else {
        const down = dp[nextRowOff + j];
        const right = dp[rowOff + j + 1];
        dp[rowOff + j] = down >= right ? down : right;
      }
    }
  }

  const ops = [];
  for (let k = Math.max(0, prefix - CONTEXT_LINES); k < prefix; k += 1) {
    ops.push({ type: 'ctx', oldLine: k + 1, newLine: k + 1, text: a[k] });
  }
  let i = 0;
  let j = 0;
  let addedLines = 0;
  let removedLines = 0;
  while (i < n && j < m) {
    if (aMid[i] === bMid[j]) {
      ops.push({ type: 'ctx', oldLine: prefix + i + 1, newLine: prefix + j + 1, text: aMid[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
      ops.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
      removedLines += 1;
      i += 1;
    } else {
      ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
      addedLines += 1;
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: aMid[i] });
    removedLines += 1;
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: bMid[j] });
    addedLines += 1;
    j += 1;
  }
  const tailEnd = Math.min(suffix, CONTEXT_LINES);
  for (let k = 0; k < tailEnd; k += 1) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    ops.push({ type: 'ctx', oldLine: oldIdx + 1, newLine: newIdx + 1, text: a[oldIdx] });
  }

  // 裁剪大段中间上下文，并应用总行数与总字节上限
  const keepFlags = new Uint8Array(ops.length);
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (ops[idx].type !== 'ctx') {
      const lo = Math.max(0, idx - CONTEXT_LINES);
      const hi = Math.min(ops.length - 1, idx + CONTEXT_LINES);
      for (let t = lo; t <= hi; t += 1) keepFlags[t] = 1;
    }
  }

  const outLines = [];
  let outBytes = 0;
  let truncated = false;
  let prevKept = -1;
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (!keepFlags[idx]) continue;
    if (prevKept >= 0 && idx > prevKept + 1) {
      outLines.push({ type: 'sep', oldLine: null, newLine: null, text: '...' });
    }
    const item = ops[idx];
    const clippedText = item.text.length > 400 ? `${item.text.slice(0, 400)}...` : item.text;
    const lineBytes = Buffer.byteLength(clippedText, 'utf8') + 16;
    if (outLines.length >= MAX_DIFF_LINES || (outBytes + lineBytes) > MAX_DIFF_TEXT_BYTES) {
      truncated = true;
      break;
    }
    outLines.push({ type: item.type, oldLine: item.oldLine, newLine: item.newLine, text: clippedText });
    outBytes += lineBytes;
    prevKept = idx;
  }

  return { lines: outLines, addedLines, removedLines, truncated, omittedReason: null };
}

export async function readTransactionFileDiff({
  rootReal,
  txnId,
  relPath,
  runtimeBaseDir = null,
  homeDir = null,
} = {}) {
  const cleanTxnId = String(txnId || '').trim();
  if (!TXN_ID_RE.test(cleanTxnId)) {
    throw makeDiffErr(400, 'INVALID_TXN_ID', '无效的事务编号 txnId。');
  }
  const cleanPath = String(relPath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!isSafeRelativePath(cleanPath)) {
    throw makeDiffErr(400, 'INVALID_DIFF_PATH', '无效的文件相对路径。');
  }

  const absRoot = await realpath(resolve(String(rootReal || '.'))).catch(() => resolve(String(rootReal || '.')));
  const layout = await resolveStudioRuntimeLayout({ workspaceRoot: absRoot, homeDir, runtimeBaseDir });
  const txnDir = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.runtimeDir, 'txn', cleanTxnId));
  const txnFile = await assertSafePathWithinBase(txnDir, join(txnDir, 'txn.json'));

  let txn;
  try {
    const st = await lstat(txnFile);
    if (st.isSymbolicLink()) throw makeDiffErr(400, 'SYMLINK_FORBIDDEN', '事务元数据禁止为符号链接。');
    txn = JSON.parse(await readFile(txnFile, 'utf8'));
  } catch (err) {
    if (err?.statusCode) throw err;
    throw makeDiffErr(404, 'TXN_NOT_FOUND', `未找到指定执行事务：${cleanTxnId}`);
  }

  if (txn.rootDigest && txn.rootDigest !== layout.rootDigest) {
    throw makeDiffErr(403, 'TXN_REPO_MISMATCH', '事务归属仓库与当前请求仓库不匹配。');
  }

  const changes = Array.isArray(txn.changes) ? txn.changes : [];
  const ch = changes.find(item => item && item.relPath === cleanPath);
  if (!ch) {
    throw makeDiffErr(404, 'TXN_FILE_NOT_FOUND', `该文件不在指定事务的变更白名单中：${cleanPath}`);
  }

  const discardedPaths = Array.isArray(txn.discardedPaths) ? txn.discardedPaths : [];
  if (discardedPaths.includes(cleanPath)) {
    return {
      ok: true,
      txnId: cleanTxnId,
      relPath: cleanPath,
      op: ch.op,
      attribution: ch.attribution || 'agent',
      discarded: true,
      superseded: false,
      omittedReason: null,
      addedLines: 0,
      removedLines: 0,
      truncated: false,
      lines: [],
      message: '本轮改动已放弃还原。',
    };
  }

  // 解析受控 execRoot（仅允许 absRoot 或本仓 draft-worktrees/<sliceId>；回收后回退 absRoot）
  let effectiveRoot = absRoot;
  if (typeof txn.execRoot === 'string' && txn.execRoot.trim()) {
    const draftBase = resolve(join(layout.runtimeDir, 'draft-worktrees'));
    try {
      const candidateReal = await realpath(resolve(txn.execRoot));
      if (candidateReal === absRoot || candidateReal.startsWith(`${draftBase}${sep}`)) {
        effectiveRoot = candidateReal;
      }
    } catch {
      effectiveRoot = absRoot;
    }
  }

  // 读取前像
  let beforeBuf = Buffer.alloc(0);
  if (ch.op !== 'added') {
    if (!ch.blobFile) {
      return {
        ok: true,
        txnId: cleanTxnId,
        relPath: cleanPath,
        op: ch.op,
        attribution: ch.attribution || 'agent',
        discarded: false,
        superseded: false,
        omittedReason: ch.preimageOmittedReason || 'preimage_omitted',
        addedLines: 0,
        removedLines: 0,
        truncated: false,
        lines: [],
      };
    }
    const blobBase = join(txnDir, 'blobs');
    const blobPath = await assertSafePathWithinBase(blobBase, join(txnDir, ch.blobFile));
    const bStat = await lstat(blobPath);
    if (bStat.isSymbolicLink() || !bStat.isFile()) {
      return {
        ok: true,
        txnId: cleanTxnId,
        relPath: cleanPath,
        op: ch.op,
        attribution: ch.attribution || 'agent',
        discarded: false,
        superseded: false,
        omittedReason: 'symlink_skipped',
        addedLines: 0,
        removedLines: 0,
        truncated: false,
        lines: [],
      };
    }
    if (bStat.size > MAX_DIFF_FILE_BYTES) {
      return {
        ok: true,
        txnId: cleanTxnId,
        relPath: cleanPath,
        op: ch.op,
        attribution: ch.attribution || 'agent',
        discarded: false,
        superseded: false,
        omittedReason: 'file_too_large',
        addedLines: 0,
        removedLines: 0,
        truncated: false,
        lines: [],
      };
    }
    beforeBuf = await readFile(blobPath);
  }

  // 读取现像（逐层 lstat 拒止软链接）
  const afterRes = await readNoSymlinkFile(effectiveRoot, cleanPath);
  if (afterRes.symlink) {
    return {
      ok: true,
      txnId: cleanTxnId,
      relPath: cleanPath,
      op: ch.op,
      attribution: ch.attribution || 'agent',
      discarded: false,
      superseded: false,
      omittedReason: 'symlink_skipped',
      addedLines: 0,
      removedLines: 0,
      truncated: false,
      lines: [],
    };
  }
  if (afterRes.tooLarge) {
    return {
      ok: true,
      txnId: cleanTxnId,
      relPath: cleanPath,
      op: ch.op,
      attribution: ch.attribution || 'agent',
      discarded: false,
      superseded: false,
      omittedReason: 'file_too_large',
      addedLines: 0,
      removedLines: 0,
      truncated: false,
      lines: [],
    };
  }

  let afterBuf = Buffer.alloc(0);
  let superseded = false;
  if (ch.op === 'deleted') {
    if (afterRes.exists && afterRes.buffer) {
      afterBuf = afterRes.buffer;
      superseded = true;
    } else {
      afterBuf = Buffer.alloc(0);
      superseded = false;
    }
  } else if (!afterRes.exists || !afterRes.buffer) {
    afterBuf = Buffer.alloc(0);
    superseded = true;
  } else {
    afterBuf = afterRes.buffer;
    const curHash = sha256Hex(afterBuf);
    superseded = Boolean(ch.postSha256 && curHash !== ch.postSha256);
  }

  if (hasBinaryNul(beforeBuf) || hasBinaryNul(afterBuf)) {
    return {
      ok: true,
      txnId: cleanTxnId,
      relPath: cleanPath,
      op: ch.op,
      attribution: ch.attribution || 'agent',
      discarded: false,
      superseded,
      omittedReason: 'binary_file',
      addedLines: 0,
      removedLines: 0,
      truncated: false,
      lines: [],
    };
  }

  const diff = computeBoundedUnifiedDiff(beforeBuf.toString('utf8'), afterBuf.toString('utf8'));
  return {
    ok: true,
    txnId: cleanTxnId,
    relPath: cleanPath,
    op: ch.op,
    attribution: ch.attribution || 'agent',
    discarded: false,
    superseded,
    omittedReason: diff.omittedReason,
    addedLines: diff.addedLines,
    removedLines: diff.removedLines,
    truncated: diff.truncated,
    lines: diff.lines,
  };
}
