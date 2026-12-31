// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @feature STU001
// @feature STU010
// @scenario S-015

import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import {
  lstat,
  readdir,
  readFile,
  realpath,
} from 'node:fs/promises';
import {
  basename,
  dirname,
  extname,
  join,
  resolve,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertSafeObjectKeys, computeEffectiveReviewStatus, isReviewDecisionStale, splitQualifiedTargetId } from '../review-state.mjs';
import { isProtocolEnumFieldValueExempt, maskSensitiveLiterals } from '../sheet-guard.mjs';
import { computePathDigest } from '../setup-advisor.mjs';
import { applyResponseLocaleToBody } from './i18n-response.mjs';

export {
  resolveRequestLocale,
  sendLocalizedJson,
  withRequestLocaleQuery,
} from './i18n-response.mjs';

export const PKG_SRC_DIR = fileURLToPath(new URL('../', import.meta.url));
export const UI_DIR = join(PKG_SRC_DIR, 'ui');
export const MAX_SSE_CLIENTS = 64;
export const STUDIO_PACKAGE_VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version || '');
  } catch {
    return '';
  }
})();

const ARCHIFY_BRIDGE_SCRIPT = `<style id="studio-archify-embed-fix">
html[data-embed="true"] body{min-height:0!important;margin:0!important;padding:0!important;overflow:auto!important;}
html[data-embed="true"] .toolbar,html[data-embed="true"] .header,html[data-embed="true"] .cards{display:none!important;}
html[data-embed="true"] .container{max-width:none!important;margin:0!important;padding:0!important;}
html[data-embed="true"] .diagram-container{display:flex!important;align-items:flex-start!important;justify-content:center!important;min-height:0!important;margin:0!important;padding:8px 12px!important;border:0!important;box-shadow:none!important;}
</style><script>
(function(){
  if(window.__studioArchifyBridge)return;
  window.__studioArchifyBridge=true;
  try{
    if(new URLSearchParams(window.location.search).get('embed')==='1'){
      document.documentElement.setAttribute('data-embed','true');
    }
  }catch(_){}
  var post=function(payload){try{if(window.parent&&window.parent!==window){window.parent.postMessage(payload,'*');}}catch(_){}};
  window.addEventListener('message',function(ev){
    var m=ev&&ev.data;
    if(!m||m.__studioArchifyHost!==true)return;
    if(m.type==='set-zoom'){
      var z=Math.max(0.4,Math.min(2.4,Number(m.zoom)||1));
      var dc=document.querySelector('.diagram-container');
      var target=dc||document.body;
      if(target){
        target.style.transformOrigin='top center';
        target.style.transform=Math.abs(z-1)<0.01?'':'scale('+z+')';
      }
    }
  });
  document.addEventListener('click',function(ev){
    var t=ev.target;
    if(!t||typeof t.closest!=='function')return;
    var el=t.closest('[data-node-id],[data-outline-node]')||t.closest('[id^="node-"]:not(#node-finder):not(#node-outline):not([id^="node-finder-"]):not([id^="node-outline-"])');
    if(!el)return;
    var nodeId=el.getAttribute('data-node-id')||el.getAttribute('data-outline-node')||'';
    if(!nodeId){
      var rawId=el.getAttribute('id')||'';
      if(rawId.indexOf('node-')===0&&rawId!=='node-finder'&&rawId!=='node-outline')nodeId=rawId.slice(5);
    }
    if(!nodeId)return;
    var label=el.getAttribute('data-node-label')||(el.hasAttribute('data-outline-node')?(el.textContent||'').trim():'')||nodeId;
    post({__studioArchify:true,type:'node-click',nodeId:nodeId,label:label});
  },true);
  document.addEventListener('keydown',function(ev){
    if(ev.key==='Escape')post({__studioArchify:true,type:'escape',nodeId:null});
    else if((ev.metaKey||ev.ctrlKey)&&!ev.altKey&&!ev.shiftKey&&String(ev.key||'').toLowerCase()==='k'){
      ev.preventDefault();
      post({__studioArchify:true,type:'focus-search',nodeId:null});
    }
  },true);
})();
</script>`;

export function injectArchifyBridgeHtml(htmlText) {
  const raw = String(htmlText ?? '');
  const idx = raw.search(/<\/body\s*>/i);
  if (idx === -1) return `${raw}\n${ARCHIFY_BRIDGE_SCRIPT}`;
  return `${raw.slice(0, idx)}${ARCHIFY_BRIDGE_SCRIPT}\n${raw.slice(idx)}`;
}

export const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export const UI_PACK_STATIC_EXTS = new Set(['.mjs', '.js', '.css', '.wasm', '.woff2', '.json', '.txt', '.svg']);
export const MANUAL_ASSET_ALLOWED_EXTS = new Set(['.png', '.json', '.html', '.md', '.svg']);
export const WATCH_BLACKLIST_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.cache',
  '.runs',
  '.release-skill',
  '.skill-family-studio',
  '.artifact-graph',
  'fixtures',
  '.evidence',
  'coverage',
  'test-results',
]);

const PACK_BLACKLISTED_SEGMENTS = new Set([
  'runtime',
  'appdata',
  'private-samples',
  'eval-vault',
  'build-env',
  '.skill-family-studio',
  '.git',
  'node_modules',
  '.runs',
  '.release-skill',
]);

const PACK_ALLOWED_EXACT_PATHS = new Set([
  'plugin.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.kimi-plugin/plugin.json',
  '.qoder-plugin/plugin.json',
  '.codebuddy-plugin/plugin.json',
  'webapp/schema.json',
  'presets/intranet-model.json',
]);

const PACK_ALLOWED_PATH_PATTERNS = [
  /^skills\/[a-z0-9][a-z0-9_-]{0,62}\/SKILL\.md$/,
  /^skills\/[a-z0-9][a-z0-9_-]{0,62}\/(?:references|scripts|templates)\/.+$/,
  /^webapp\/(?:dist|src)\/.+$/,
  /^artifacts\/(?:requirements|stories|scenarios)\/.+$/,
  /^artifacts\/processes\/(?:bpmn|cards|activities|meetings)\/.+$/,
];

const RELEASE_ALLOWED_EXACT_PATHS = new Set([
  ...PACK_ALLOWED_EXACT_PATHS,
  'package.json',
  'artifact-graph.config.yaml',
  'artifact-profiles/project.yaml',
  'agent-methods.yaml',
]);

const RELEASE_ALLOWED_PATH_PATTERNS = [
  ...PACK_ALLOWED_PATH_PATTERNS,
  /^src\/.+$/,
  /^scripts\/.+$/,
  /^docs\/.+$/,
  /^artifacts\/user-stories\/.+$/,
];

export const TEXT_SCRUB_EXTS = new Set([
  '.md', '.json', '.yaml', '.yml', '.mjs', '.js', '.ts', '.py',
  '.css', '.html', '.svg', '.txt', '.bpmn', '.xml', '.sh', '.csv',
]);

export function isWatchBlacklistedPath(rawFilename = '') {
  const norm = String(rawFilename ?? '').replace(/\\/g, '/');
  if (!norm) return false;
  const segs = norm.split('/').filter(Boolean);
  if (segs.some(seg => WATCH_BLACKLIST_SEGMENTS.has(seg))) return true;
  const leaf = segs[segs.length - 1] || '';
  // ui-state.json 及原子写临时文件仅保存客户端界面导航/引导/外观偏好，不得清空仓库图谱缓存或触发全仓 SSE 重刷风暴
  if (leaf === 'ui-state.json' || leaf.startsWith('ui-state.json.') || /\.tmp$/i.test(leaf)) {
    return true;
  }
  return false;
}

export function isBlacklistedRepoRelPath(relPath = '') {
  const segs = String(relPath ?? '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (segs.length === 0) return true;
  if (segs.some(seg => PACK_BLACKLISTED_SEGMENTS.has(seg))) return true;
  const leaf = segs[segs.length - 1];
  if (leaf === '.env' || leaf.startsWith('.env.')) return true;
  if (/\.(?:pem|key|p12|pfx)$/i.test(leaf)) return true;
  if (leaf === 'auth.json' || /id_rsa/i.test(leaf)) return true;
  return false;
}

export function isPackAllowlistedRelPath(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').normalize('NFC').replace(/^\/+/, '');
  if (isBlacklistedRepoRelPath(norm)) return false;
  if (PACK_ALLOWED_EXACT_PATHS.has(norm)) return true;
  return PACK_ALLOWED_PATH_PATTERNS.some(re => re.test(norm));
}

export function isPromotableReleaseRelPath(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').normalize('NFC').replace(/^\/+/, '');
  if (isBlacklistedRepoRelPath(norm)) return false;
  if (RELEASE_ALLOWED_EXACT_PATHS.has(norm)) return true;
  return RELEASE_ALLOWED_PATH_PATTERNS.some(re => re.test(norm));
}

let cachedExecDriverMod = null;
export async function loadExecutionDriverMod() {
  if (cachedExecDriverMod) return cachedExecDriverMod;
  try {
    const localPath = fileURLToPath(new URL('../../../execution-driver/src/index.mjs', import.meta.url));
    if (existsSync(localPath)) {
      const localMod = await import(pathToFileURL(localPath).href);
      cachedExecDriverMod = localMod;
      return localMod;
    }
  } catch {}
  let pkg = null;
  try {
    pkg = await import('skill-family-execution-driver');
    if (
      typeof pkg?.probeAvailableHosts === 'function'
      && typeof pkg?.classifyEndpointTier === 'function'
      && typeof pkg?.scrubSecretsFromErrorText === 'function'
    ) {
      cachedExecDriverMod = pkg;
      return pkg;
    }
  } catch {}
  cachedExecDriverMod = pkg || {};
  return cachedExecDriverMod;
}

export function scrubSecretsFromErrorText(text, ...extraSecrets) {
  if (typeof cachedExecDriverMod?.scrubSecretsFromErrorText === 'function') {
    return cachedExecDriverMod.scrubSecretsFromErrorText(text, ...extraSecrets);
  }
  let out = String(text ?? '');
  for (const sec of extraSecrets) {
    if (typeof sec === 'string' && sec.trim()) {
      out = out.split(sec).join('[已脱敏密钥]');
    }
  }
  return out;
}

function classifyEndpointTier(targetBaseUrl) {
  if (typeof cachedExecDriverMod?.classifyEndpointTier === 'function') {
    return cachedExecDriverMod.classifyEndpointTier(targetBaseUrl);
  }
  try {
    const host = new URL(String(targetBaseUrl)).hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
    if (
      host === 'localhost' || host === '127.0.0.1' || host === '::1'
      || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.corp')
      || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      return 'intranet_private';
    }
  } catch {}
  return 'public_cloud';
}

export function maskDeepStringsWithSecrets(val, extraSecrets = [], endpointTier = 'public_cloud', seen = new Set(), fieldKey = null) {
  const secrets = Array.isArray(extraSecrets) ? extraSecrets : [];
  if (typeof val === 'string') {
    if (fieldKey && isProtocolEnumFieldValueExempt(fieldKey, val, { extraSecrets: secrets })) return val;
    const firstPass = secrets.length > 0 ? scrubSecretsFromErrorText(val, ...secrets) : val;
    return maskSensitiveLiterals(firstPass, { extraSecrets: secrets, endpointTier });
  }
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return null;
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      return val.map(item => maskDeepStringsWithSecrets(item, secrets, endpointTier, seen));
    }
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = maskDeepStringsWithSecrets(v, secrets, endpointTier, seen, k);
    }
    return out;
  } finally {
    seen.delete(val);
  }
}

export async function collectDiskFilesWithOverlay({
  repoReal,
  draftFilesOverlayDir = null,
  allowPredicate = isPromotableReleaseRelPath,
  extraSecrets = [],
} = {}) {
  const filesMap = {};
  const excludedBlacklistedPaths = [];

  const scanRoot = async baseDir => {
    const startSt = await lstat(baseDir).catch(() => null);
    if (!startSt || startSt.isSymbolicLink() || !startSt.isDirectory()) return;
    const baseResolved = await realpath(baseDir).catch(() => resolve(baseDir));

    const walk = async (dirAbs, relPrefix = '') => {
      const ents = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
      ents.sort((a, b) => a.name.localeCompare(b.name));
      for (const ent of ents) {
        const relNorm = (relPrefix ? `${relPrefix}/${ent.name}` : ent.name).replace(/\\/g, '/').normalize('NFC');
        if (isBlacklistedRepoRelPath(relNorm)) {
          excludedBlacklistedPaths.push(relNorm);
          continue;
        }
        const childAbs = join(dirAbs, ent.name);
        const st = await lstat(childAbs).catch(() => null);
        if (!st) continue;
        if (st.isDirectory()) {
          if (st.isSymbolicLink()) continue;
          await walk(childAbs, relNorm);
          continue;
        }
        if (!allowPredicate(relNorm)) continue;
        if (st.isSymbolicLink() || !st.isFile()) {
          throw Object.assign(Object.assign(new Error(`受管发布目录禁止符号链接文件：${relNorm}`), { i18nKey: 'server.error.http_security_1', i18nParams: { p1: relNorm } }), {
            statusCode: 400,
            code: 'SYMLINK_FORBIDDEN_IN_PACK',
          });
        }
        const realChild = await realpath(childAbs).catch(() => null);
        if (!realChild || (realChild !== baseResolved && !realChild.startsWith(`${baseResolved}/`) && !realChild.startsWith(`${baseResolved}\\`))) {
          throw Object.assign(Object.assign(new Error(`受管文件越界：${relNorm}`), { i18nKey: 'server.error.http_security_2', i18nParams: { p1: relNorm } }), {
            statusCode: 403,
            code: 'PATH_ESCAPE_FORBIDDEN',
          });
        }
        const rawBuf = await readFile(realChild);
        if (TEXT_SCRUB_EXTS.has(extname(relNorm).toLowerCase())) {
          const maskedText = maskSensitiveLiterals(rawBuf.toString('utf8'), { extraSecrets });
          filesMap[relNorm] = Buffer.from(maskedText, 'utf8');
        } else {
          filesMap[relNorm] = rawBuf;
        }
      }
    };
    await walk(baseResolved);
  };

  if (repoReal) await scanRoot(repoReal);
  if (draftFilesOverlayDir) await scanRoot(draftFilesOverlayDir);
  return {
    filesMap,
    excludedBlacklistedPaths: [...new Set(excludedBlacklistedPaths)],
  };
}

export function hasValidIndependentReviewReceipt(item, { strictIndependent = false } = {}) {
  const rev = item?.independentReview;
  if (!rev || typeof rev !== 'object' || rev.isPassing === false) return false;
  const statusToken = String(rev.status || '').trim().toLowerCase();
  const hashStatusToken = String(rev.hashStatus || '').trim().toLowerCase();
  const hashMatched = (statusToken === 'matched' || (!statusToken && hashStatusToken === 'matched'))
    && (!hashStatusToken || hashStatusToken === 'matched');
  if (!hashMatched || String(rev.verdict || '').trim().toUpperCase() !== 'PASS') return false;
  if (String(rev.independenceStatus || '').trim().toLowerCase() === 'same_family_self_review') return false;
  return strictIndependent ? rev.independent === true : rev.independent !== false;
}

export function buildScopedReviewStore({ store, repoId, repoReal }) {
  const targetReal = repoReal ? resolve(String(repoReal)) : null;
  const repoDigest = targetReal ? computePathDigest(targetReal) : null;
  const repoLeaf = targetReal ? basename(targetReal) : null;
  const matchRepoIds = new Set([repoId, repoDigest, repoLeaf].filter(Boolean));
  const strictQualified = Boolean(repoId);

  const slicedDecisions = {};
  for (const [k, v] of Object.entries(store?.decisions || {})) {
    const { repoId: keyRepo } = splitQualifiedTargetId(k);
    if (keyRepo !== null) {
      if (!matchRepoIds.has(keyRepo)) continue;
    } else if (strictQualified) {
      continue;
    }
    slicedDecisions[k] = v;
  }

  const slicedAnnotations = [];
  for (const ann of Array.isArray(store?.annotations) ? store.annotations : []) {
    if (!ann || typeof ann !== 'object') continue;
    const { repoId: annRepo } = splitQualifiedTargetId(ann.target);
    if (annRepo !== null) {
      if (!matchRepoIds.has(annRepo)) continue;
    } else if (strictQualified) {
      continue;
    }
    slicedAnnotations.push(ann);
  }

  return {
    slicedDecisions,
    slicedAnnotations,
    scopedStore: {
      schemaVersion: store?.schemaVersion || 2,
      decisions: slicedDecisions,
      annotations: slicedAnnotations,
    },
  };
}

export function evaluateReviewItemEffectiveStatus(item, repoId, scopedStore, slicedDecisions) {
  const raw = String(item?.target || item?.uid || '').trim();
  const qTarget = !raw ? '' : (raw.startsWith('repo:') ? raw : (repoId ? `repo:${repoId}:${raw}` : raw));
  let eff = qTarget ? computeEffectiveReviewStatus(qTarget, scopedStore) : 'pending';
  // 若曾审批通过但当前内容已变化（含历史无 contentSha256 旧签收），自动退回待复审（防审后改稿漏检）
  const decRec = qTarget ? slicedDecisions[qTarget] : null;
  if (eff === 'approved' && isReviewDecisionStale(decRec, item)) {
    eff = 'pending';
  }
  return { qTarget, eff };
}

export function buildRepoSlicedReviewSummary({
  store,
  repoId,
  repoReal,
  uiState = null,
  totalReviewItems = 0,
  reviewItems = null,
  repoTier = null,
}) {
  const normalizedRepoTier = typeof repoTier === 'string' && repoTier.trim()
    ? repoTier.trim().toLowerCase()
    : null;
  const isSupportTier = normalizedRepoTier === 'support';
  const { slicedDecisions, slicedAnnotations, scopedStore } = buildScopedReviewStore({
    store,
    repoId,
    repoReal,
  });

  let changesRequestedCount = 0, approvedCount = 0, reviewingCount = 0, deferredCount = 0, pendingCount = 0;
  let humanApprovedCount = 0, missingIndependentReceiptCount = 0;
  const missingIndependentReceiptPathSet = new Set(), missingIndependentReceiptKeySet = new Set();
  let baselineCount = 0, referenceCount = 0, activeTotal = 0;

  if (Array.isArray(reviewItems)) {
    const seenQualified = new Set();
    for (const item of reviewItems) {
      if (!item || typeof item !== 'object') continue;
      if (item.isMachineContract || item.reviewScope === 'reference' || item.isTestSpec) {
        referenceCount += 1;
        continue;
      }
      const { qTarget, eff } = evaluateReviewItemEffectiveStatus(item, repoId, scopedStore, slicedDecisions);
      if (qTarget) seenQualified.add(qTarget);
      if (item.reviewScope === 'baseline') {
        baselineCount += 1;
        if (eff === 'changes_requested') changesRequestedCount += 1;
        else if (eff === 'reviewing') reviewingCount += 1;
        continue;
      }
      activeTotal += 1;
      if (eff === 'approved') humanApprovedCount += 1;
      if (isSupportTier) {
        // support 仓严格双满足（AND）：人工阶段② approved 且存在 matched + PASS + independent === true（非同族自审）的独立收据；收据缺口与人工状态正交统计
        const hasStrictIndependentPassReceipt = hasValidIndependentReviewReceipt(item, { strictIndependent: true });
        if (!hasStrictIndependentPassReceipt) {
          const relPath = String(item.path || item.relPath || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
          if (relPath) missingIndependentReceiptPathSet.add(relPath);
          const rawTarget = String(item.target || item.uid || '').trim();
          missingIndependentReceiptKeySet.add(relPath ? `path:${relPath}` : `uid:${rawTarget || activeTotal}`);
        }
        if (eff === 'changes_requested') changesRequestedCount += 1;
        else if (eff === 'approved') {
          if (hasStrictIndependentPassReceipt) approvedCount += 1;
          else pendingCount += 1;
        } else if (eff === 'reviewing') reviewingCount += 1;
        else if (eff === 'deferred') deferredCount += 1;
        else pendingCount += 1;
      } else {
        // 非 support 仓保留原有兼容逻辑，仅认可非同族自审且未显式标为 non-independent 的 matched PASS 收据
        const hasMatchedPassReceipt = hasValidIndependentReviewReceipt(item, { strictIndependent: false });
        if (eff === 'changes_requested') changesRequestedCount += 1;
        else if (eff === 'approved' || (eff === 'pending' && hasMatchedPassReceipt)) approvedCount += 1;
        else if (eff === 'reviewing') reviewingCount += 1;
        else if (eff === 'deferred') deferredCount += 1;
        else pendingCount += 1;
      }
    }
    for (const qTarget of Object.keys(slicedDecisions)) {
      if (seenQualified.has(qTarget)) continue;
      const eff = computeEffectiveReviewStatus(qTarget, scopedStore);
      if (eff === 'changes_requested') changesRequestedCount += 1;
      else if (eff === 'reviewing') reviewingCount += 1;
    }
    missingIndependentReceiptCount = missingIndependentReceiptKeySet.size;
  } else {
    const targetKeys = new Set(Object.keys(slicedDecisions));
    for (const ann of slicedAnnotations) {
      if (ann.target) targetKeys.add(ann.target);
    }
    for (const qTarget of targetKeys) {
      const eff = computeEffectiveReviewStatus(qTarget, scopedStore);
      if (eff === 'changes_requested') changesRequestedCount += 1;
      else if (eff === 'approved') approvedCount += 1;
      else if (eff === 'reviewing') reviewingCount += 1;
      else if (eff === 'deferred') deferredCount += 1;
      else if (eff === 'pending') pendingCount += 1;
    }
    const reviewedFallback = approvedCount + changesRequestedCount + reviewingCount + deferredCount;
    humanApprovedCount = approvedCount;
    activeTotal = Math.max(Number(totalReviewItems) || 0, reviewedFallback + pendingCount);
    pendingCount = Math.max(pendingCount, Math.max(0, activeTotal - reviewedFallback));
  }

  const reviewed = approvedCount + changesRequestedCount + reviewingCount + deferredCount;
  const total = activeTotal;
  const humanUnapprovedCount = Math.max(0, activeTotal - humanApprovedCount);
  const unresolvedAnnotationsCount = slicedAnnotations.filter(a => !a.resolved).length;
  const openReturnedSampleCount = Array.isArray(uiState?.returnSamples)
    ? uiState.returnSamples.filter(item => item && !item.resolved).length
    : (uiState?.returnedSampleTodo && !uiState.returnedSampleTodo.resolved ? 1 : 0);
  // Carbon P0-2: 仍在工作区的 active 文档标为 deferred 不得放行下游推进，统一计入阻断数
  const unreviewedBlockingCount = pendingCount + reviewingCount + changesRequestedCount + deferredCount;

  return {
    repoTier: normalizedRepoTier,
    changesRequestedCount,
    unresolvedAnnotationsCount,
    openReturnedSampleCount,
    approvedCount,
    reviewingCount,
    deferredCount,
    pendingCount,
    humanApprovedCount,
    humanUnapprovedCount,
    missingIndependentReceiptCount,
    missingIndependentReceiptPaths: [...missingIndependentReceiptPathSet].sort(),
    reviewed,
    total,
    activeTotal,
    baselineCount,
    referenceCount,
    unreviewedBlockingCount,
    hasUnreviewedBlocking: unreviewedBlockingCount > 0 || unresolvedAnnotationsCount > 0,
  };
}

function resolveVendorAssetEntry({ routePath, resolveCandidates, pkgDepthFromFile = 2 }) {
  for (const spec of resolveCandidates) {
    try {
      const resolvedUrl = import.meta.resolve(spec);
      const filePath = fileURLToPath(resolvedUrl);
      const st = lstatSync(filePath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      let pkgAnchor = filePath;
      for (let i = 0; i < pkgDepthFromFile; i += 1) {
        pkgAnchor = dirname(pkgAnchor);
      }
      const realAnchor = realpathSync(pkgAnchor);
      const realFile = realpathSync(filePath);
      if (realFile !== realAnchor && !realFile.startsWith(`${realAnchor}/`) && !realFile.startsWith(`${realAnchor}\\`)) {
        continue;
      }
      return { ok: true, routePath, file: realFile, type: MIME_TYPES['.mjs'] };
    } catch {
      // try next candidate
    }
  }
  return {
    ok: false,
    routePath,
    i18nKey: 'server.error.http_security_3', i18nParams: { p1: routePath }, error: `未能通过 import.meta.resolve 定位受管前端依赖资源：${routePath}`,
  };
}

function resolveSharedRedactionAsset(assetFileName) {
  const routePath = `/assets/shared/${assetFileName}`;
  const candidates = [];
  try {
    candidates.push(fileURLToPath(new URL(`../../../execution-driver/src/${assetFileName}`, import.meta.url)));
  } catch {}
  try {
    const driverEntry = fileURLToPath(import.meta.resolve('skill-family-execution-driver'));
    candidates.push(join(dirname(driverEntry), assetFileName));
  } catch {}
  for (const cand of candidates) {
    try {
      const st = lstatSync(cand);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const realFile = realpathSync(cand);
      return { ok: true, routePath, file: realFile, type: MIME_TYPES['.mjs'] };
    } catch {}
  }
  return {
    ok: false,
    routePath,
    i18nKey: 'server.error.http_security_3',
    i18nParams: { p1: routePath },
    error: `未能定位共享脱敏核心静态模块：${routePath}`,
  };
}

export const SHARED_ASSET_MAP = new Map([
  ['/assets/shared/redaction-core.mjs', resolveSharedRedactionAsset('redaction-core.mjs')],
  ['/assets/shared/redaction-png.mjs', resolveSharedRedactionAsset('redaction-png.mjs')],
  ['/markdown-table-utils.mjs', { ok: true, file: join(PKG_SRC_DIR, 'markdown-table-utils.mjs'), type: MIME_TYPES['.mjs'] }],
  ['/assets/markdown-table-utils.mjs', { ok: true, file: join(PKG_SRC_DIR, 'markdown-table-utils.mjs'), type: MIME_TYPES['.mjs'] }],
]);

export const VENDOR_ASSET_MAP = new Map([
  [
    '/assets/vendor/markdown-it.esm.min.mjs',
    resolveVendorAssetEntry({
      routePath: '/assets/vendor/markdown-it.esm.min.mjs',
      resolveCandidates: ['markdown-it/browser', 'markdown-it/dist/browser/markdown-it.esm.min.mjs'],
      pkgDepthFromFile: 3,
    }),
  ],
  [
    '/assets/vendor/purify.es.mjs',
    resolveVendorAssetEntry({
      routePath: '/assets/vendor/purify.es.mjs',
      resolveCandidates: ['dompurify', 'dompurify/dist/purify.es.mjs'],
      pkgDepthFromFile: 2,
    }),
  ],
]);

let cachedHandoffCollectorMod = null;
export async function loadHandoffCollectorOptional() {
  if (cachedHandoffCollectorMod !== null) return cachedHandoffCollectorMod;
  try {
    const mod = await import('../handoff-collector.mjs');
    cachedHandoffCollectorMod = mod || false;
  } catch {
    cachedHandoffCollectorMod = false;
  }
  return cachedHandoffCollectorMod;
}

export function sendJson(res, statusCode, body) {
  const localizedBody = applyResponseLocaleToBody(body, res);
  const bytes = Buffer.from(JSON.stringify(localizedBody), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(bytes);
}

export function sendXlsxBuffer(res, bytes, filename = 'export.xlsx', extraHeaders = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${String(filename).replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(buf);
}

export function isSafeFetchSite(req, { isMutation = false } = {}) {
  const raw = req.headers['sec-fetch-site'];
  if (raw === undefined || raw === null || String(raw).trim() === '') return true;
  const val = String(raw).trim().toLowerCase();
  if (isMutation) return val === 'same-origin';
  return val === 'same-origin' || val === 'none';
}

export function isSafeLoopbackHost(req) {
  const rawHost = req.headers.host;
  if (rawHost === undefined || rawHost === '') return true;
  if (typeof rawHost !== 'string') return false;
  const trimmed = rawHost.trim();
  if (!trimmed || /[/?#@\\\s]/.test(trimmed)) return false;
  try {
    const parsed = new URL(`http://${trimmed}`);
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

export function isSafeLoopbackOrigin(req, expectedPort = null) {
  const origin = req.headers.origin;
  if (origin === undefined || origin === '') return true;
  if (typeof origin !== 'string') return false;
  const trimmed = origin.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return false;
    if (expectedPort !== null && expectedPort !== undefined && Number(expectedPort) > 0) {
      const originPort = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
      if (originPort !== Number(expectedPort)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveEffectiveEndpointTier({ securityTier, requestedEndpointTier }) {
  if (securityTier === 'intranet') {
    return requestedEndpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private';
  }
  return 'public_cloud';
}

export async function readJsonBody(req, maxBytes = 262144) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(Object.assign(new Error(`请求体超过大小上限（${Math.round(maxBytes / 1024)}KB）。`), { i18nKey: 'server.error.http_security_4', i18nParams: { p1: Math.round(maxBytes / 1024) } }), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw Object.assign(Object.assign(new Error(`无效的 JSON 请求体：${error.message}`), { i18nKey: 'server.error.http_security_5', i18nParams: { p1: error.message } }), { statusCode: 400 });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(Object.assign(new Error('请求体顶层须为 JSON 对象。'), { i18nKey: 'server.error.http_security_6', i18nParams: {  } }), { statusCode: 400 });
  }
  if (/"__proto__"\s*:|"constructor"\s*:|"prototype"\s*:/.test(raw)) {
    throw Object.assign(Object.assign(new Error('请求体包含受保护的原型属性名，已拒绝执行。'), { i18nKey: 'server.error.http_security_7', i18nParams: {  } }), { statusCode: 400 });
  }
  assertSafeObjectKeys(parsed);
  return parsed;
}

export function normalizeStudioTab(rawTab) {
  if (!rawTab) return null;
  const clean = String(rawTab).trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'overview') return 'guide';
  if (clean === 'monitor') return 'runtime';
  if (clean === 'wizard' || clean === 'guided') return 'workbench';
  if (['workbench', 'lifecycle', 'guide', 'graph', 'review', 'runtime'].includes(clean)) return clean;
  return 'graph';
}

export function safeDecodeUri(raw, label = '请求路径') {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(Object.assign(new Error(`非法的百分号编码${label}。`), { i18nKey: 'server.error.http_security_8', i18nParams: { p1: label } }), { statusCode: 400 });
  }
}

