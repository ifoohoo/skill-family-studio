// @requirement REQ-STUDIO-029
// @spec SPEC-STUDIO-ZERO-EXTERNAL-AGY-20261214
// 跨仓问题/需求一键直录收件箱（.artifact-inbox/ideas.jsonl）：严格校验 allowedRoots、软链拒止、目标仓 L2 单仓写租约与公开仓脱敏拦截。

import { lstat, mkdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { writeFileAtomic } from 'skill-family-harness-node';
import { defaultWriteLeaseManager } from '../execution-txn-manager/write-lease.mjs';
import { sanitizePublicText } from '../markdown-render.mjs';
import { readUiState } from '../runtime-store.mjs';
import { inspectPublicChatSensitivity } from '../sheet-guard/redaction.mjs';

function makeInboxErr(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function isWithin(baseReal, candidateReal) {
  const rel = relative(baseReal, candidateReal);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export async function addCrossRepoInboxIdea({
  targetRepoReal,
  allowedRoots = [],
  title = '',
  body = '',
  sourceRepoId = '',
  kind = 'bug',
  extraSecrets = [],
  homeDir = null,
  runtimeBaseDir = null,
} = {}) {
  const cleanTitle = String(title || '').trim().slice(0, 160);
  const cleanBody = String(body || '').trim().slice(0, 2000);
  if (!cleanTitle) {
    throw makeInboxErr(400, 'INBOX_TITLE_REQUIRED', '请填写跨仓收件箱条目标题。');
  }

  const rawTarget = resolve(String(targetRepoReal || ''));
  const tStat = await lstat(rawTarget).catch(() => null);
  if (!tStat || tStat.isSymbolicLink() || !tStat.isDirectory()) {
    throw makeInboxErr(400, 'INVALID_TARGET_REPO', '目标仓库目录不存在或为非法符号链接。');
  }
  const absTarget = await realpath(rawTarget);
  const allowedReals = [];
  for (const r of (Array.isArray(allowedRoots) ? allowedRoots : [])) {
    if (!r) continue;
    allowedReals.push(await realpath(resolve(String(r))).catch(() => resolve(String(r))));
  }
  if (allowedReals.length > 0 && !allowedReals.some(base => isWithin(base, absTarget))) {
    throw makeInboxErr(403, 'TARGET_OUTSIDE_ALLOWED_ROOTS', '目标仓库超出允许写入的目录边界。');
  }

  // 读取目标仓安全档位：若为 public 档位则强制执行敏感信息与绝对路径脱敏拦截
  const targetUi = await readUiState({ workspaceRoot: absTarget, homeDir, runtimeBaseDir }).catch(() => null);
  const targetSecTier = targetUi?.state?.securityTier || 'public';
  const combined = `${cleanTitle}\n${cleanBody}`;
  if (targetSecTier !== 'intranet' && targetSecTier !== 'intranet_private') {
    const sens = inspectPublicChatSensitivity(combined, { endpointTier: 'public_cloud', extraSecrets });
    if (sens.intercepted) {
      throw makeInboxErr(
        409,
        'CROSS_REPO_SENSITIVE_BLOCKED',
        sens.message || '检测到待跨仓写入公开仓的内容包含未脱敏凭据或商密信息，已拦截。',
      );
    }
  }

  const safeTitle = sanitizePublicText(cleanTitle);
  const safeBody = sanitizePublicText(cleanBody);
  const relInboxPath = '.artifact-inbox/ideas.jsonl';

  return await defaultWriteLeaseManager.withWriteLease(
    { rootReal: absTarget, owner: 'inbox:cross-repo-add', kind: 'deterministic' },
    async () => {
      const inboxDir = join(absTarget, '.artifact-inbox');
      await mkdir(inboxDir, { recursive: true });
      const inboxFile = join(absTarget, relInboxPath);
      let existingText = '';
      let maxNum = 0;
      try {
        const st = await lstat(inboxFile);
        if (st.isSymbolicLink()) throw makeInboxErr(403, 'SYMLINK_FORBIDDEN', '收件箱文件禁止为符号链接。');
        existingText = await readFile(inboxFile, 'utf8');
        for (const line of existingText.split('\n')) {
          const t = line.trim();
          if (!t) continue;
          try {
            const obj = JSON.parse(t);
            const m = /^IDEA-(\d+)$/.exec(String(obj?.id || ''));
            if (m) maxNum = Math.max(maxNum, Number(m[1]));
          } catch {}
        }
      } catch (err) {
        if (err?.statusCode) throw err;
        if (err?.code !== 'ENOENT') throw err;
      }

      const nextId = `IDEA-${String(maxNum + 1).padStart(4, '0')}`;
      const standardText = safeBody ? `${safeTitle}\n\n${safeBody}` : safeTitle;
      const record = {
        id: nextId,
        kind: ['bug', 'feature', 'improvement', 'gap'].includes(String(kind)) ? String(kind) : 'bug',
        status: 'open',
        title: safeTitle,
        body: safeBody,
        text: standardText,
        sourceRepo: sourceRepoId ? String(sourceRepoId).slice(0, 120) : null,
        createdAt: new Date().toISOString(),
      };
      const prefix = existingText && !existingText.endsWith('\n') ? `${existingText}\n` : existingText;
      const nextContent = `${prefix}${JSON.stringify(record)}\n`;
      await writeFileAtomic(absTarget, relInboxPath, nextContent);
      return { ok: true, id: nextId, relPath: relInboxPath, record };
    },
  );
}
