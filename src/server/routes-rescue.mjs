// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022
// @scenario S-027

/**
 * 零磁盘 src/ui 依赖的独立内联恢复页（GET /__rescue）：
 * - 严格每请求 128-bit 随机 nonce CSP、零 innerHTML、零外部链接、零直嵌 CSRF；
 * - 复用既有 GET /api/studio/driver/csrf、GET /api/studio/txns 与 POST /api/studio/txn/discard；
 * - 对 locked_consumer / ?role=colleague 硬返 403 CONSUMER_LOCKED_READONLY，对只读模式禁用回滚。
 */

import { randomBytes } from 'node:crypto';
import { readUiState } from '../runtime-store.mjs';
import { isSafeFetchSite, isSafeLoopbackHost, sendJson } from './http-security.mjs';

function buildRescueHtml({ nonce, writable, repoLabel }) {
  const safeWritable = writable ? '1' : '0';
  const safeRepoText = String(repoLabel || '').replace(/[<>&"']/g, '');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Skill Family Studio 独立恢复台</title>
  <style nonce="${nonce}">
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #171715;
      color: #f3f1ec;
      line-height: 1.5;
    }
    .wrap { max-width: 920px; margin: 0 auto; }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 16px;
      border-bottom: 1px solid #30302b;
      margin-bottom: 16px;
    }
    h1 { margin: 0; font-size: 20px; font-weight: 600; }
    .meta { color: #b8b5ab; font-size: 13px; margin-top: 4px; }
    .bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    button {
      border: 1px solid #3f3f38;
      background: #252521;
      color: #f3f1ec;
      border-radius: 6px;
      padding: 6px 12px;
      font-size: 13px;
      cursor: pointer;
    }
    button:hover:not(:disabled) { background: #31312b; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-warn { border-color: #b45309; background: #451a03; color: #fde68a; }
    .btn-warn:hover:not(:disabled) { background: #78350f; }
    .notice {
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid #3f3f38;
      background: #20201d;
      margin-bottom: 16px;
      font-size: 13px;
    }
    .list { display: flex; flex-direction: column; gap: 12px; }
    .card {
      border: 1px solid #30302b;
      background: #20201d;
      border-radius: 8px;
      padding: 14px;
    }
    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 8px;
    }
    .txn-id { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; font-weight: 600; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 12px;
      background: #30302b;
      color: #e5e2d8;
    }
    .badge-warn { background: #451a03; color: #fde68a; }
    .badge-ok { background: #052e16; color: #86efac; }
    .files {
      margin: 8px 0 0;
      padding-left: 18px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      color: #c8c5bc;
    }
    .status-line { margin-top: 8px; font-size: 12px; color: #b8b5ab; }
  </style>
</head>
<body data-writable="${safeWritable}">
  <div class="wrap">
    <header>
      <div>
        <h1>Studio 独立事务恢复台</h1>
        <div class="meta" id="rescueRepoMeta">当前工作区：${safeRepoText || '默认主仓库'} | 零磁盘前端资产依赖</div>
      </div>
      <div class="bar">
        <button type="button" id="refreshBtn">刷新事务列表</button>
        <button type="button" id="backHomeBtn">返回主工作台</button>
      </div>
    </header>
    <div class="notice" id="rescueStatus">正在读取当前仓库事务记录…</div>
    <section class="list" id="txnList"></section>
  </div>
  <script nonce="${nonce}">
    (function () {
      const writable = document.body.dataset.writable === '1';
      const statusEl = document.getElementById('rescueStatus');
      const listEl = document.getElementById('txnList');
      const refreshBtn = document.getElementById('refreshBtn');
      const backHomeBtn = document.getElementById('backHomeBtn');
      let csrfToken = null;

      function setStatus(text) {
        statusEl.textContent = String(text || '');
      }

      async function fetchCsrf() {
        const res = await fetch('/api/studio/driver/csrf', {
          method: 'GET',
          headers: { 'X-Studio-Request': '1' },
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.token) {
          throw new Error(data.error || '无法换取 CSRF 令牌');
        }
        csrfToken = data.token;
        return csrfToken;
      }

      function createEl(tag, text, className) {
        const node = document.createElement(tag);
        if (text !== null && text !== undefined) node.textContent = String(text);
        if (className) node.className = className;
        return node;
      }

      async function discardTxn(txnId, btnEl) {
        if (!writable) return;
        btnEl.disabled = true;
        setStatus('正在按严格哈希校验回滚事务 ' + txnId + '…');
        try {
          if (!csrfToken) await fetchCsrf();
          const res = await fetch('/api/studio/txn/discard', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Studio-Request': '1',
            },
            body: JSON.stringify({
              txnId,
              csrfToken,
              includeUnattributed: false,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (data.nextCsrfToken || data.csrfToken) {
            csrfToken = data.nextCsrfToken || data.csrfToken;
          }
          if (!res.ok || !data.ok) {
            throw new Error(data.error || data.message || ('回滚失败 (HTTP ' + res.status + ')'));
          }
          setStatus('事务 ' + txnId + ' 已按前像完整回滚并清理待确认项。');
          await loadTxns();
        } catch (err) {
          setStatus('回滚受阻：' + String(err && err.message ? err.message : err));
          btnEl.disabled = false;
        }
      }

      async function loadTxns() {
        listEl.replaceChildren();
        setStatus(writable ? '正在读取事务列表…' : '当前处于只读模式（--readonly），仅可查看事务记录，回滚按钮已禁用。');
        try {
          const res = await fetch('/api/studio/txns?limit=30', {
            method: 'GET',
            headers: { 'X-Studio-Request': '1' },
            cache: 'no-store',
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) {
            throw new Error(data.error || ('读取失败 (HTTP ' + res.status + ')'));
          }
          const txns = Array.isArray(data.txns) ? data.txns : [];
          if (txns.length === 0) {
            setStatus('当前仓库暂无仓外事务记录。');
            return;
          }
          setStatus(
            writable
              ? ('已加载 ' + txns.length + ' 条近期事务。仅在确认需要恢复至改动前基线时点击回滚。')
              : ('已加载 ' + txns.length + ' 条近期事务（只读模式，回滚已禁用）。')
          );
          for (const tx of txns) {
            const card = createEl('article', null, 'card');
            const head = createEl('div', null, 'card-head');
            const left = createEl('div', null, 'bar');
            left.append(createEl('span', tx.txnId || '(未知事务)', 'txn-id'));
            const stText = String(tx.status || 'unknown') + (tx.timeoutKind ? (' / ' + tx.timeoutKind) : '');
            const badgeCls = tx.status === 'discarded'
              ? 'badge badge-ok'
              : ((tx.status === 'blocked' || tx.status === 'timed_out' || tx.status === 'aborted') ? 'badge badge-warn' : 'badge');
            left.append(createEl('span', stText, badgeCls));
            head.append(left);

            const changes = Array.isArray(tx.changes) ? tx.changes : [];
            const canRollback = writable && tx.status !== 'discarded' && changes.length > 0;
            const rollbackBtn = createEl('button', tx.status === 'discarded' ? '已回滚' : '回滚此事务', canRollback ? 'btn-warn' : '');
            rollbackBtn.type = 'button';
            rollbackBtn.disabled = !canRollback;
            rollbackBtn.addEventListener('click', () => { void discardTxn(tx.txnId, rollbackBtn); });
            head.append(rollbackBtn);
            card.append(head);

            const infoText = '时间：' + String(tx.createdAt || '') + ' | 变更文件：' + changes.length + ' 项'
              + (tx.errorMessage ? (' | 异常：' + tx.errorMessage) : '');
            card.append(createEl('div', infoText, 'status-line'));

            if (changes.length > 0) {
              const ul = createEl('ul', null, 'files');
              for (const ch of changes.slice(0, 20)) {
                const line = String(ch.changeType || 'modified') + ' ' + String(ch.relPath || '');
                ul.append(createEl('li', line));
              }
              if (changes.length > 20) {
                ul.append(createEl('li', '其余 ' + (changes.length - 20) + ' 个文件已折叠'));
              }
              card.append(ul);
            }
            listEl.append(card);
          }
        } catch (err) {
          setStatus('无法加载事务列表：' + String(err && err.message ? err.message : err));
        }
      }

      refreshBtn.addEventListener('click', () => { void loadTxns(); });
      backHomeBtn.addEventListener('click', () => { location.href = '/'; });
      void loadTxns();
    })();
  </script>
</body>
</html>`;
}

export async function handleRescueRoute(ctx, req, res, url, pathname, reqMethod) {
  if (pathname !== '/__rescue') return false;
  if (!['GET', 'HEAD'].includes(reqMethod)) {
    sendJson(res, 405, { ok: false, i18nKey: 'server.error.method_get_or_head_only', i18nParams: {}, error: '仅支持 GET 或 HEAD 请求。' });
    return true;
  }
  if (!isSafeLoopbackHost(req) || !isSafeFetchSite(req, { isMutation: false })) {
    sendJson(res, 403, { ok: false, code: 'FORBIDDEN_FETCH_SITE', i18nKey: 'server.error.rescue_forbidden_fetch_site', i18nParams: {}, error: '已拒绝非本地同源请求。' });
    return true;
  }
  const roleParam = String(url.searchParams.get('role') || '').trim().toLowerCase();
  const uiRes = await readUiState({
    workspaceRoot: ctx.activeRootReal,
    homeDir: ctx.effectiveHomeDir,
    runtimeBaseDir: ctx.runtimeBaseDir,
  }).catch(() => null);
  if (roleParam === 'colleague' || uiRes?.state?.consumerLockMode === 'locked_consumer') {
    sendJson(res, 403, {
      ok: false,
      code: 'CONSUMER_LOCKED_READONLY',
      i18nKey: 'server.error.rescue_consumer_locked',
      i18nParams: {},
      error: '当前处于同事只读或消费锁定模式（locked_consumer），禁止访问事务恢复台。',
    });
    return true;
  }

  const nonce = randomBytes(16).toString('base64');
  const writable = Boolean(ctx.activeWritable && !ctx.readonlyLocked);
  const html = buildRescueHtml({
    nonce,
    writable,
    repoLabel: ctx.activeRootReal,
  });
  const bodyBuf = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.end(reqMethod === 'HEAD' ? undefined : bodyBuf);
  return true;
}
