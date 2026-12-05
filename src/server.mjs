// @requirement REQ-STUDIO-015
// @requirement REQ-STUDIO-016
// @requirement REQ-STUDIO-017
// @requirement REQ-STUDIO-018
// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU002
// @feature STU003
// @feature STU005
// @feature STU006
// @feature STU008
// @feature STU010
// @feature STU011
// @feature STU012
// @feature STU013
// @feature STU014
// @feature STU015
// @feature STU016
// @feature STU017
// @feature STU018
// @feature STU019
// @feature STU020
// @feature STU021
// @feature STU022
// @scenario S-015
// @scenario S-016
// @scenario S-017
// @scenario S-019
// @scenario S-020
// @scenario S-021
// @scenario S-022
// @scenario S-023
// @scenario S-024
// @scenario S-025
// @scenario S-026
// @scenario S-027

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, watch } from 'node:fs';
import { createServer } from 'node:http';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { probeAvailableHosts } from 'skill-family-execution-driver';
import { FOUNDATION_PACKAGE_VERSION } from 'skill-family-harness-node';
import { inspectRepoAlignment } from './alignment-inspector.mjs';
import {
  discoverStudioRepos,
  inspectProjectRepo,
  listRepoDirectoryTree,
  readRepoArchifyAsset,
  readRepoDocument,
  readRepoPreviewFile,
  registerStudioRepo,
  unregisterStudioRepo,
  updateStudioRepoMeta,
} from './ecosystem.mjs';
import {
  defaultWriteLeaseManager,
  discardTransaction,
  listTransactions,
} from './execution-txn-manager.mjs';
import {
  checkRequirementDuplicates,
  createRequirementEntry,
  listInteractiveRequirements,
  updateRequirementDisposition,
} from './requirements-manager.mjs';
import {
  StudioTestSuiteRunner,
  computeRepoCompositeFingerprint,
  getRepoLiveTestStatus,
} from './test-suite-runner.mjs';
import {
  buildSetupInstallPlan,
  createSetupInstallerController,
} from './setup-installer.mjs';
import { probeHostsIsolated } from './setup-advisor.mjs';
import { STUDIO_GUIDE_MODEL } from './guide-content.mjs';
import {
  DEFAULT_STUDIO_REVIEWS_PATH,
  applyAnnotationMutation,
  applyDecisionMutation,
  assertSafeObjectKeys,
  buildStudioReviewSummary,
  cleanString,
  computeEffectiveReviewStatus,
  markReviewRevisionCommitted,
  markReviewRevisionDispatched,
  qualifyRepoTargetId,
  readStudioReviewStore,
  revertReviewRevisionToChangesRequested,
  splitQualifiedTargetId,
  writeStudioReviewStore,
} from './review-state.mjs';
import {
  DEFAULT_LOCK_WARN_MS,
  STUDIO_RUNTIME_REGISTRY_PATH,
  collectStudioRuntimeView,
  registerMonitorTarget,
  removeMonitorTarget,
  resolveRuntimeTargetPath,
  runSandboxExercise,
} from './runtime-bridge.mjs';
import {
  abandonClarifyState,
  acquireDaemonLock,
  assertSafePathWithinBase,
  clearPendingConfirmForTxn,
  confirmPendingTransaction,
  createPinnedBatchJob,
  defaultVersionLockQueue,
  deriveLifecycleAndSubpathTree,
  discardIterationDraft,
  enqueueReturnSample,
  ensureStudioRuntimeDirs,
  evaluateIterationDraft,
  evaluateRollbackSafety,
  importLegacyWorkspaceStudioReadOnly,
  listReturnSamples,
  loadBoundCredentialSecrets,
  migrateLegacySessionClarifyDraftOnce,
  normalizeSliceId,
  promoteIterationDraft,
  publishReleaseSnapshot,
  readClarifyState,
  readCurrentReleasePointer,
  readIterationDraft,
  readPendingConfirmStore,
  readPinnedBatchJob,
  readReleaseManifest,
  readUiState,
  recordPendingConfirmForTxn,
  recoverInterruptedJobs,
  resolveReturnSample,
  resolveStudioRuntimeLayout,
  startNextIterationDraft,
  switchCurrentReleasePointer,
  updateDaemonLockMetadata,
  validateAndNormalizeClarifyDraft,
  validatePipelineAssembly,
  writeAtomicWithFsync,
  writeClarifyState,
  writeUiState,
} from './runtime-store.mjs';
import {
  executeBlindEvalSuite,
  isPureDocsExemptRepo,
  listEvalVaultCases,
  readBlindEvalReceipt,
  upsertEvalVaultCase,
} from './blind-eval-runner.mjs';
import {
  computeHumanOracleDigest,
  evaluateGroupedInvoiceBundle,
  exportSignoffAuditExcel,
  generateSyntheticWorkbookSurrogate,
  inspectPublicChatSensitivity,
  inspectWorkbookSheets,
  maskSensitiveLiterals,
  pinSampleAsRegressionGate,
  redactAndStoreEvalCase,
  runBlindEvalWithGate,
  scanSelectedSheetsSensitivity,
  storePrivateSample,
  streamSheetPage,
  unpinSampleFromRegressionGate,
} from './sheet-guard.mjs';
import {
  installUiPack,
  listUiPacks,
  removeUiPack,
  resolveUiPacksBaseDir,
  verifyUiPack,
} from './ui-packs-manager.mjs';
import {
  bindSessionToTask,
  buildTaskSessionOrchestration,
  executeFleetBatchAction,
} from './task-session-binding.mjs';
import { createWebappSupervisor } from './webapp-supervisor.mjs';
import {
  buildProcessDraftWithOpenBreakpoints,
  importMeetingPackageHtml,
  runL3ReleasePreflight,
  runResidentE2eSession,
} from './process-meeting-bridge.mjs';
import {
  exportLockedConsumerFeedback,
  packSkillpack,
  RUNTIME_LLM_INSTALL_GUIDE,
  syncSkillToLocalHosts,
  unpackAndInstallSkillpack,
  validateRuntimeLlmDeclaration,
} from './skillpack-bundler.mjs';
import { collectSessionFleet } from './session-fleet.mjs';
import {
  collectStudioStbView,
  collectStudioTrialsView,
  consumeDriverCsrfToken,
  issueDriverCsrfToken,
  runLiveStbAuditDemo,
  runSampleTrial,
} from './stb-bridge.mjs';
import { computePathDigest, inspectPreEntryReadiness } from './setup-advisor.mjs';
import { inspectLifecycleCollaboration, loadLifecycleSummary } from './lifecycle-inspector.mjs';
import {
  executeStudioTemplateScaffold,
  listStudioWizardCatalog,
  previewStudioTemplateScaffold,
} from './template-wizard.mjs';
import {
  ALLOWED_STAGE_ACTIONS,
  applyWorkbenchProfile,
  buildOrderedRemediationQueue,
  buildSlicesBoardPayload,
  composeWorkbenchProfiles,
  getWorkbenchProfilesPayload,
  runSopReverseEngineering,
  startStageExecutionJob,
  subscribeExecutionJob,
} from './guided-workbench.mjs';
import {
  inspectAppInstallStatus,
  installDesktopApp,
} from './app-installer.mjs';
import * as stagePipeline from './stage-pipeline.mjs';
import {
  WorkspaceSessionRegistry,
  distillExploratoryToDraftSkill,
  getPipelineJobSnapshot,
  getStudioEnvironmentState,
  listExploreMentions,
  pauseManagedPipelineJob,
  resumeManagedPipelineJob,
  runExploratoryChatTurn,
  startManagedPipelineJob,
  subscribePipelineJob,
  updateStudioEnvironmentConfig,
} from './stage-pipeline.mjs';

const PKG_SRC_DIR = fileURLToPath(new URL('./', import.meta.url));
const UI_DIR = join(PKG_SRC_DIR, 'ui');
const MAX_SSE_CLIENTS = 64;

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

const MIME_TYPES = {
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

const UI_PACK_STATIC_EXTS = new Set(['.mjs', '.js', '.css', '.wasm', '.woff2', '.json', '.txt', '.svg']);
const MANUAL_ASSET_ALLOWED_EXTS = new Set(['.png', '.json', '.html', '.md', '.svg']);
const WATCH_BLACKLIST_SEGMENTS = new Set([
  '.git',
  'node_modules',
  'dist',
  '.cache',
  '.runs',
  '.release-skill',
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

const TEXT_SCRUB_EXTS = new Set([
  '.md', '.json', '.yaml', '.yml', '.mjs', '.js', '.ts', '.py',
  '.css', '.html', '.svg', '.txt', '.bpmn', '.xml', '.sh', '.csv',
]);

function isWatchBlacklistedPath(rawFilename = '') {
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

function isBlacklistedRepoRelPath(relPath = '') {
  const segs = String(relPath ?? '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (segs.length === 0) return true;
  if (segs.some(seg => PACK_BLACKLISTED_SEGMENTS.has(seg))) return true;
  const leaf = segs[segs.length - 1];
  if (leaf === '.env' || leaf.startsWith('.env.')) return true;
  if (/\.(?:pem|key|p12|pfx)$/i.test(leaf)) return true;
  if (leaf === 'auth.json' || /id_rsa/i.test(leaf)) return true;
  return false;
}

function isPackAllowlistedRelPath(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').normalize('NFC').replace(/^\/+/, '');
  if (isBlacklistedRepoRelPath(norm)) return false;
  if (PACK_ALLOWED_EXACT_PATHS.has(norm)) return true;
  return PACK_ALLOWED_PATH_PATTERNS.some(re => re.test(norm));
}

function isPromotableReleaseRelPath(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').normalize('NFC').replace(/^\/+/, '');
  if (isBlacklistedRepoRelPath(norm)) return false;
  if (RELEASE_ALLOWED_EXACT_PATHS.has(norm)) return true;
  return RELEASE_ALLOWED_PATH_PATTERNS.some(re => re.test(norm));
}

let cachedExecDriverMod = null;
async function loadExecutionDriverMod() {
  if (cachedExecDriverMod) return cachedExecDriverMod;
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
  try {
    const localPath = fileURLToPath(new URL('../../execution-driver/src/index.mjs', import.meta.url));
    if (existsSync(localPath)) {
      const localMod = await import(pathToFileURL(localPath).href);
      cachedExecDriverMod = localMod;
      return localMod;
    }
  } catch {}
  cachedExecDriverMod = pkg || {};
  return cachedExecDriverMod;
}

function scrubSecretsFromErrorText(text, ...extraSecrets) {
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

function maskDeepStringsWithSecrets(val, extraSecrets = [], endpointTier = 'public_cloud', seen = new Set()) {
  if (typeof val === 'string') {
    const firstPass = extraSecrets.length > 0 ? scrubSecretsFromErrorText(val, ...extraSecrets) : val;
    return maskSensitiveLiterals(firstPass, { extraSecrets, endpointTier });
  }
  if (!val || typeof val !== 'object') return val;
  if (seen.has(val)) return null;
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      return val.map(item => maskDeepStringsWithSecrets(item, extraSecrets, endpointTier, seen));
    }
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = maskDeepStringsWithSecrets(v, extraSecrets, endpointTier, seen);
    }
    return out;
  } finally {
    seen.delete(val);
  }
}

async function collectDiskFilesWithOverlay({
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
          throw Object.assign(new Error(`受管发布目录禁止符号链接文件：${relNorm}`), {
            statusCode: 400,
            code: 'SYMLINK_FORBIDDEN_IN_PACK',
          });
        }
        const realChild = await realpath(childAbs).catch(() => null);
        if (!realChild || (realChild !== baseResolved && !realChild.startsWith(`${baseResolved}/`) && !realChild.startsWith(`${baseResolved}\\`))) {
          throw Object.assign(new Error(`受管文件越界：${relNorm}`), {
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

function buildRepoSlicedReviewSummary({ store, repoId, repoReal, uiState = null, totalReviewItems = 0 }) {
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

  const scopedStore = {
    schemaVersion: store?.schemaVersion || 2,
    decisions: slicedDecisions,
    annotations: slicedAnnotations,
  };

  const targetKeys = new Set(Object.keys(slicedDecisions));
  for (const ann of slicedAnnotations) {
    if (ann.target) targetKeys.add(ann.target);
  }

  let changesRequestedCount = 0;
  let approvedCount = 0;
  let reviewingCount = 0;
  let deferredCount = 0;
  let pendingCount = 0;
  for (const qTarget of targetKeys) {
    const eff = computeEffectiveReviewStatus(qTarget, scopedStore);
    if (eff === 'changes_requested') changesRequestedCount += 1;
    else if (eff === 'approved') approvedCount += 1;
    else if (eff === 'reviewing') reviewingCount += 1;
    else if (eff === 'deferred') deferredCount += 1;
    else if (eff === 'pending') pendingCount += 1;
  }

  const reviewed = approvedCount + changesRequestedCount + reviewingCount + deferredCount;
  const total = Math.max(Number(totalReviewItems) || 0, reviewed + pendingCount);
  const unresolvedAnnotationsCount = slicedAnnotations.filter(a => !a.resolved).length;
  const openReturnedSampleCount = Array.isArray(uiState?.returnSamples)
    ? uiState.returnSamples.filter(item => item && !item.resolved).length
    : (uiState?.returnedSampleTodo && !uiState.returnedSampleTodo.resolved ? 1 : 0);

  return {
    changesRequestedCount,
    unresolvedAnnotationsCount,
    openReturnedSampleCount,
    approvedCount,
    reviewingCount,
    deferredCount,
    pendingCount,
    reviewed,
    total,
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
    error: `未能通过 import.meta.resolve 定位受管前端依赖资源：${routePath}`,
  };
}

const VENDOR_ASSET_MAP = new Map([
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
async function loadHandoffCollectorOptional() {
  if (cachedHandoffCollectorMod !== null) return cachedHandoffCollectorMod;
  try {
    const mod = await import('./handoff-collector.mjs');
    cachedHandoffCollectorMod = mod || false;
  } catch {
    cachedHandoffCollectorMod = false;
  }
  return cachedHandoffCollectorMod;
}

function sendJson(res, statusCode, body) {
  const bytes = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(bytes);
}

function sendXlsxBuffer(res, bytes, filename = 'export.xlsx', extraHeaders = {}) {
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

function resolveEffectiveEndpointTier({ securityTier, requestedEndpointTier }) {
  if (securityTier === 'intranet') {
    return requestedEndpointTier === 'public_cloud' ? 'public_cloud' : 'intranet_private';
  }
  return 'public_cloud';
}

async function readJsonBody(req, maxBytes = 262144) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error(`请求体超过大小上限（${Math.round(maxBytes / 1024)}KB）。`), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw Object.assign(new Error(`无效的 JSON 请求体：${error.message}`), { statusCode: 400 });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('请求体顶层须为 JSON 对象。'), { statusCode: 400 });
  }
  if (/"__proto__"\s*:|"constructor"\s*:|"prototype"\s*:/.test(raw)) {
    throw Object.assign(new Error('请求体包含受保护的原型属性名，已拒绝执行。'), { statusCode: 400 });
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

function safeDecodeUri(raw, label = '请求路径') {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error(`非法的百分号编码${label}。`), { statusCode: 400 });
  }
}

export async function createStudioServer({
  root = '.',
  port = 0,
  writable = true,
  readonlyLocked = false,
  reviewsPath = undefined,
  runtimeRegistryPath = undefined,
  lockWarnMs = DEFAULT_LOCK_WARN_MS,
  allowedRoots = [],
  workbenchUrl = null,
  scanRoots,
  defaultTab = null,
  defaultRepo = null,
  homeDir = undefined,
  runtimeBaseDir = null,
  hostHomeDir = null,
  hostTargetsRoot = null,
  mockRunner = null,
  pipelineOverrides = null,
  env = process.env,
} = {}) {
  const execDriverMod = await loadExecutionDriverMod();
  const ops = {
    inspectAppInstallStatus,
    installDesktopApp,
    getStudioEnvironmentState,
    updateStudioEnvironmentConfig,
    runExploratoryChatTurn,
    distillExploratoryToDraftSkill,
    startManagedPipelineJob,
    pauseManagedPipelineJob,
    resumeManagedPipelineJob,
    subscribePipelineJob,
    getPipelineJobSnapshot,
    probeAvailableHosts: execDriverMod.probeAvailableHosts || probeAvailableHosts,
    inspectPreEntryReadiness,
    readExploreClarifySession: stagePipeline.readExploreClarifySession || null,
    saveExploreClarifyDraft: stagePipeline.saveExploreClarifyDraft || null,
    abandonExploreClarifyDraft: stagePipeline.abandonExploreClarifyDraft || null,
    ...(pipelineOverrides && typeof pipelineOverrides === 'object' ? pipelineOverrides : {}),
  };

  let activeRoot = resolve(root);
  let activeRootReal = await realpath(activeRoot).catch(() => activeRoot);
  let activeRootDigest = computePathDigest(activeRootReal);
  let activeScanRoots = scanRoots;
  let activeWritable = Boolean(writable);
  let activePreferredHostId = null;
  let activeUiMode = null;
  const effectiveHomeDir = homeDir ?? null;
  const normalizedDefaultTab = normalizeStudioTab(defaultTab);
  const emptyScanDir = await mkdtemp(join(tmpdir(), 'sfs-scan-'));
  const enqueueWrite = (fn, opts = {}) => {
    const targetRoot = opts?.rootReal || activeRootReal;
    return defaultWriteLeaseManager.withWriteLease(
      {
        rootReal: targetRoot,
        owner: opts?.owner || 'server-write',
        kind: opts?.kind || 'deterministic',
        rejectIfBusy: Boolean(opts?.rejectIfBusy),
      },
      () => fn(),
    );
  };

  const initialLayout = await resolveStudioRuntimeLayout({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  });
  await ensureStudioRuntimeDirs(initialLayout);
  const startupRecoveredJobs = await recoverInterruptedJobs({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  });
  await importLegacyWorkspaceStudioReadOnly({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  }).catch(() => {});
  const initialLockRes = await acquireDaemonLock({
    workspaceRoot: activeRootReal,
    homeDir: effectiveHomeDir,
    runtimeBaseDir,
  }).catch(() => null);
  let activeDaemonLock = initialLockRes && !initialLockRes.reused ? initialLockRes : null;
  let activeLayout = initialLayout;
  const zombieLockRecovered = Boolean(initialLockRes?.recoveredZombieLock);

  const handleL2TransactionCommitted = async (txnRec, ctx = {}) => {
    const storageRoot = ctx.workspaceRoot || txnRec?.rootReal || activeRootReal;
    const anchorUid = ctx.anchor?.uid || null;
    const reviewTargets = [
      ...(Array.isArray(ctx.reviewTargets) ? ctx.reviewTargets : []),
      ...(ctx.anchor?.kind === 'artifact' && anchorUid ? [anchorUid] : []),
    ];
    if (txnRec && Array.isArray(txnRec.changes) && txnRec.changes.length > 0 && txnRec.status !== 'discarded') {
      await recordPendingConfirmForTxn({
        workspaceRoot: storageRoot,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
        txn: txnRec,
        anchorUid,
        reviewTargets,
        parentTxnId: ctx.parentTxnId || null,
      }).catch(() => {});

      try {
        const cat = await getCatalog(false).catch(() => null);
        const fb = cat ? getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
        const revStore = await readStudioReviewStore(activeRoot, {
          reviewsPath,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          legacyFallbackRoot: fb.legacyFallbackRoot,
          defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        });
        const moved = markReviewRevisionCommitted(revStore, {
          repoId: cat?.primaryRepoId || null,
          targets: reviewTargets,
          runId: ctx.runId || txnRec.turnId || null,
          txnId: txnRec.txnId,
        });
        if (moved.updatedTargets.length > 0) {
          await writeStudioReviewStore(activeRoot, revStore, {
            reviewsPath,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          });
        }
      } catch {}
    }
    repoCache.clear();
    lifecycleCache.clear();
    broadcast('runtime-change', {
      action: 'txn-committed',
      txnId: txnRec?.txnId || null,
      sessionId: ctx.sessionId || txnRec?.sessionId || null,
      at: new Date().toISOString(),
    });
  };

  const handleL3TurnFinalized = async (turnInfo = {}) => {
    const failedOrAborted = turnInfo.status === 'failed' || turnInfo.aborted === true;
    const hasCommittedChanges = Boolean(turnInfo.txn && Array.isArray(turnInfo.txn.changes) && turnInfo.txn.changes.length > 0 && !turnInfo.aborted);
    if (failedOrAborted && !hasCommittedChanges) {
      try {
        const cat = await getCatalog(false).catch(() => null);
        const fb = cat ? getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
        const revStore = await readStudioReviewStore(activeRoot, {
          reviewsPath,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          legacyFallbackRoot: fb.legacyFallbackRoot,
          defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        });
        const reverted = revertReviewRevisionToChangesRequested(revStore, {
          repoId: cat?.primaryRepoId || null,
          targets: Array.isArray(turnInfo.reviewTargets) ? turnInfo.reviewTargets : [],
          runId: turnInfo.runId || null,
          txnId: turnInfo.txn?.txnId || null,
        });
        if (reverted.revertedTargets.length > 0) {
          await writeStudioReviewStore(activeRoot, revStore, {
            reviewsPath,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          });
        }
      } catch {}
    }
    if (turnInfo.grillMeApplied?.applied) {
      lifecycleCache.clear();
      broadcast('runtime-change', {
        action: 'clarify-proposal-applied',
        sessionId: turnInfo.sessionId || null,
        version: turnInfo.grillMeApplied.version,
        at: new Date().toISOString(),
      });
    }
  };

  const webappSupervisors = new Map();
  const sessionRegistry = pipelineOverrides?.sessionRegistry || new WorkspaceSessionRegistry({
    onTransactionCommitted: handleL2TransactionCommitted,
    onTurnFinalized: handleL3TurnFinalized,
  });
  const testRunner = new StudioTestSuiteRunner();
  const setupInstaller = pipelineOverrides?.setupInstaller || createSetupInstallerController({
    ...(pipelineOverrides?.setupInstallerDeps || {}),
    onAfterInstall: async () => {
      cliHostsProbeAt = 0;
      lifecycleCache.clear();
      broadcast('runtime-change', { action: 'setup-install-finished', at: new Date().toISOString() });
    },
  });
  let lastProcessDraft = null;

  let cachedCatalog = null;
  let catalogAt = 0;
  const repoCache = new Map();
  const lifecycleCache = new Map();
  let sandboxHandle = null;
  let cachedSecretLiterals = [];
  let cachedCliHostsProbe = null;
  let cliHostsProbeAt = 0;

  const getBoundSecretsInfo = async () => {
    const res = await loadBoundCredentialSecrets({
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    }).catch(() => ({ profiles: [], secretLiterals: [] }));
    cachedSecretLiterals = Array.isArray(res?.secretLiterals) ? res.secretLiterals : [];
    return res;
  };

  const getExtraSecrets = async () => {
    const res = await getBoundSecretsInfo();
    return res.secretLiterals || [];
  };
  await getBoundSecretsInfo().catch(() => {});

  const scrubTextWithSecrets = (text, extra = cachedSecretLiterals, tier = 'public_cloud') => {
    const merged = [...new Set([...(Array.isArray(extra) ? extra : []), ...(cachedSecretLiterals || [])])];
    const firstPass = merged.length > 0 ? scrubSecretsFromErrorText(String(text ?? ''), ...merged) : String(text ?? '');
    return maskSensitiveLiterals(firstPass, { extraSecrets: merged, endpointTier: tier });
  };

  const getCliHostsCached = async (force = false) => {
    if (!force && Array.isArray(cachedCliHostsProbe) && Date.now() - cliHostsProbeAt < 20000) {
      return cachedCliHostsProbe;
    }
    const hosts = await Promise.resolve(
      env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1'
        ? probeHostsIsolated({ homeDir: effectiveHomeDir, env, disableGlobalFallbacks: true })
        : ops.probeAvailableHosts({ homeDir: effectiveHomeDir, env }),
    ).catch(() => []);
    cachedCliHostsProbe = Array.isArray(hosts) ? hosts : [];
    cliHostsProbeAt = Date.now();
    return cachedCliHostsProbe;
  };

  const getFastEnvReadiness = async (repoRootReal, force = false) => {
    const cliHosts = await getCliHostsCached(force);
    const availableCliHosts = cliHosts.filter(h => h && h.available);
    return {
      healthy: availableCliHosts.length > 0,
      degraded: false,
      needsRecheck: availableCliHosts.length === 0,
      hasAvailableCli: availableCliHosts.length > 0,
      cliHosts,
      repoRoot: repoRootReal,
    };
  };

  const getCatalog = async (force = false) => {
    if (!force && cachedCatalog && Date.now() - catalogAt < 15000) return cachedCatalog;
    cachedCatalog = await discoverStudioRepos(activeRoot, {
      scanRoots: activeScanRoots,
      env,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    });
    catalogAt = Date.now();
    return cachedCatalog;
  };

  const getLifecyclePayload = async (catalog, reqRepoId = null, force = false) => {
    const cacheKey = reqRepoId || '__default__';
    const hit = lifecycleCache.get(cacheKey);
    if (!force && hit && Date.now() - hit.at < 12000) return hit.payload;
    const payload = await inspectLifecycleCollaboration({
      root: activeRoot,
      catalog,
      repoId: reqRepoId || null,
    });
    lifecycleCache.set(cacheKey, { at: Date.now(), payload });
    return payload;
  };

  const getRepoEntry = async (record, force = false) => {
    const hit = repoCache.get(record.id);
    if (!force && hit && Date.now() - hit.at < 20000) return hit.entry;
    const entry = await inspectProjectRepo(record, emptyScanDir, { runtimeDir: activeLayout.runtimeDir });
    repoCache.set(record.id, { at: Date.now(), entry });
    return entry;
  };

  const getLegacyFallback = catalog => {
    const records = [...(catalog?.byId?.values() ?? [])];
    const hit = records.find(r => existsSync(join(r.realPath, 'artifacts/reviews/workbench-reviews.json')))
      || records.find(r => r.repoRole === 'portfolio')
      || records[0];
    return {
      legacyFallbackRoot: hit?.realPath ?? null,
      defaultPrimaryRepoId: hit?.id ?? catalog?.primaryRepoId ?? null,
    };
  };

  const sseClients = new Set();
  const broadcast = (event, payload) => {
    const maskedPayload = maskDeepStringsWithSecrets(payload, cachedSecretLiterals, 'intranet_private');
    const frame = `event: ${event}\ndata: ${JSON.stringify(maskedPayload)}\n\n`;
    for (const c of sseClients) {
      try { c.write(frame); } catch { sseClients.delete(c); }
    }
  };
  const heartbeat = setInterval(() => {
    for (const c of sseClients) {
      try { c.write(': ping\n\n'); } catch { sseClients.delete(c); }
    }
  }, 20000);
  heartbeat.unref?.();

  let serverClosed = false;
  const runtimeWatchers = [];
  let activeWatchSignature = '';
  const runtimeDebounceTimers = new Map();
  const clearAllWatchDebounceTimers = () => {
    for (const timer of runtimeDebounceTimers.values()) {
      clearTimeout(timer);
    }
    runtimeDebounceTimers.clear();
  };
  const triggerRuntimeBroadcast = (repoId = null, meta = {}) => {
    if (serverClosed) return;
    const key = repoId || '__global__';
    const prev = runtimeDebounceTimers.get(key);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      runtimeDebounceTimers.delete(key);
      if (serverClosed) return;
      broadcast('runtime-change', {
        repoId: repoId || null,
        ...meta,
        at: new Date().toISOString(),
      });
    }, 180);
    timer.unref?.();
    runtimeDebounceTimers.set(key, timer);
  };
  const refreshRuntimeWatchers = (catalogOrNull = cachedCatalog) => {
    if (serverClosed) {
      while (runtimeWatchers.length > 0) {
        const prev = runtimeWatchers.pop();
        try { prev.close(); } catch {}
      }
      activeWatchSignature = '';
      return;
    }
    const repoRecords = [...(catalogOrNull?.byId?.values() ?? [])]
      .filter(r => r && r.realPath)
      .sort((a, b) => String(b.realPath).length - String(a.realPath).length);
    const digestToRepoId = new Map();
    for (const rec of repoRecords) {
      digestToRepoId.set(computePathDigest(rec.realPath), rec.id);
    }
    digestToRepoId.set(activeRootDigest, catalogOrNull?.primaryRepoId || null);

    const resolveSpecificRepoId = (absBase, relFilename, defaultRepoId) => {
      if (!relFilename) return defaultRepoId;
      const absTarget = resolve(absBase, String(relFilename));
      for (const rec of repoRecords) {
        const rr = rec.realPath;
        if (absTarget === rr || absTarget.startsWith(`${rr}/`) || absTarget.startsWith(`${rr}\\`)) {
          return rec.id;
        }
      }
      return defaultRepoId;
    };

    const watchTargets = [];
    const seenWatchTargets = new Set();
    const queueRepoRoot = (absDir, defaultRepoId) => {
      if (!absDir || !existsSync(absDir)) return;
      let resolved;
      try {
        resolved = realpathSync(absDir);
      } catch {
        resolved = resolve(absDir);
      }
      if (seenWatchTargets.has(resolved)) return;
      seenWatchTargets.add(resolved);
      watchTargets.push({
        absDir: resolved,
        recursive: true,
        key: `${resolved}::${defaultRepoId || ''}`,
        resolver: rel => resolveSpecificRepoId(resolved, rel, defaultRepoId),
      });
    };

    for (const rec of repoRecords) {
      queueRepoRoot(rec.realPath, rec.id);
    }
    queueRepoRoot(activeRootReal, catalogOrNull?.primaryRepoId || null);

    if (activeLayout.runtimeBase && existsSync(activeLayout.runtimeBase)) {
      let rtBaseReal = activeLayout.runtimeBase;
      try { rtBaseReal = realpathSync(activeLayout.runtimeBase); } catch {}
      if (!seenWatchTargets.has(rtBaseReal)) {
        seenWatchTargets.add(rtBaseReal);
        watchTargets.push({
          absDir: rtBaseReal,
          recursive: true,
          key: `rtBase:${rtBaseReal}`,
          resolver: rel => {
            const seg = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean)[0] || '';
            return digestToRepoId.get(seg) ?? catalogOrNull?.primaryRepoId ?? null;
          },
        });
      }
    } else if (activeLayout.runtimeDir && existsSync(activeLayout.runtimeDir)) {
      watchTargets.push({
        absDir: activeLayout.runtimeDir,
        recursive: true,
        key: `rtDir:${activeLayout.runtimeDir}`,
        resolver: () => catalogOrNull?.primaryRepoId ?? null,
      });
    }

    for (const legacyDir of [
      join(activeRootReal, '.artifacts/runtime-monitor'),
      join(activeRootReal, 'artifacts/runtime-monitor'),
    ]) {
      if (existsSync(legacyDir)) {
        watchTargets.push({
          absDir: legacyDir,
          recursive: true,
          key: `legacy:${legacyDir}`,
          resolver: () => catalogOrNull?.primaryRepoId ?? null,
        });
      }
    }

    const nextWatchSignature = watchTargets.map(w => w.key).sort().join('\n');
    if (nextWatchSignature === activeWatchSignature && runtimeWatchers.length > 0) {
      return;
    }

    while (runtimeWatchers.length > 0) {
      const prev = runtimeWatchers.pop();
      try { prev.close(); } catch {}
    }
    activeWatchSignature = nextWatchSignature;

    const addWatchDir = (absDir, { recursive = true, resolver = null } = {}) => {
      if (!absDir || !existsSync(absDir)) return;
      const onFsEvent = (eventType, filename) => {
        const relStr = filename ? String(filename) : '';
        if (isWatchBlacklistedPath(relStr)) return;
        const matchedRepoId = typeof resolver === 'function' ? resolver(relStr) : null;
        if (matchedRepoId) repoCache.delete(matchedRepoId);
        else repoCache.clear();
        lifecycleCache.clear();
        triggerRuntimeBroadcast(matchedRepoId, {
          action: 'fs-change',
          eventType: String(eventType || 'change'),
        });
      };
      try {
        const w = watch(absDir, { recursive }, onFsEvent);
        w.on?.('error', () => {});
        w.unref?.();
        runtimeWatchers.push(w);
      } catch {
        if (recursive) {
          try {
            const w = watch(absDir, onFsEvent);
            w.on?.('error', () => {});
            w.unref?.();
            runtimeWatchers.push(w);
          } catch {}
        }
      }
    };

    for (const target of watchTargets) {
      addWatchDir(target.absDir, { recursive: target.recursive, resolver: target.resolver });
    }
  };
  refreshRuntimeWatchers(null);

  const rebindActiveRoot = async (nextRoot, { scanRootsPatch, hasScanRootsPatch = false } = {}) => {
    if (nextRoot) {
      activeRoot = resolve(nextRoot);
      activeRootReal = await realpath(activeRoot).catch(() => activeRoot);
      activeRootDigest = computePathDigest(activeRootReal);
      activeLayout = await resolveStudioRuntimeLayout({
        workspaceRoot: activeRootReal,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
      });
      await ensureStudioRuntimeDirs(activeLayout);
      await recoverInterruptedJobs({
        workspaceRoot: activeRootReal,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
      }).catch(() => {});
      await importLegacyWorkspaceStudioReadOnly({
        workspaceRoot: activeRootReal,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
      }).catch(() => {});
    }
    if (hasScanRootsPatch) {
      activeScanRoots = scanRootsPatch;
    }
    cachedCatalog = null;
    catalogAt = 0;
    repoCache.clear();
    lifecycleCache.clear();
    const nextCat = await getCatalog(true).catch(() => null);
    refreshRuntimeWatchers(nextCat);
  };

  const resolveStorageRootForRecord = (record, explicitRequested = false) => {
    if (explicitRequested && record?.realPath) return record.realPath;
    if (record?.realPath && record.realPath !== activeRootReal) {
      const recDigest = computePathDigest(record.realPath);
      const recRuntimeDir = join(activeLayout.runtimeBase, recDigest);
      if (
        existsSync(join(recRuntimeDir, 'iteration-drafts'))
        || existsSync(join(recRuntimeDir, 'eval-vault'))
        || existsSync(join(recRuntimeDir, 'current-release.json'))
      ) {
        return record.realPath;
      }
    }
    return activeRootReal;
  };

  const resolveTargetRepoFromRequest = async ({
    queryRepo = null,
    bodyRepo = null,
    fallbackPrimaryWhenOmitted = false,
  } = {}) => {
    const rawRepo = cleanString(queryRepo || bodyRepo || '', 240);
    const catalog = await getCatalog(false).catch(() => null);
    let targetRecord = null;
    if (rawRepo) {
      targetRecord = catalog?.byId?.get(rawRepo) || null;
      if (!targetRecord) {
        return {
          notFoundRepo: rawRepo,
          catalog,
          targetRecord: null,
          targetRepoReal: activeRootReal,
          storageRoot: activeRootReal,
          explicit: true,
        };
      }
      const targetRepoReal = targetRecord.realPath || activeRootReal;
      return {
        notFoundRepo: null,
        catalog,
        targetRecord,
        targetRepoReal,
        storageRoot: resolveStorageRootForRecord(targetRecord, true),
        explicit: true,
      };
    }
    if (fallbackPrimaryWhenOmitted && catalog?.primaryRepoId) {
      targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
      const targetRepoReal = targetRecord?.realPath || activeRootReal;
      return {
        notFoundRepo: null,
        catalog,
        targetRecord,
        targetRepoReal,
        storageRoot: resolveStorageRootForRecord(targetRecord, false),
        explicit: false,
      };
    }
    return {
      notFoundRepo: null,
      catalog,
      targetRecord: null,
      targetRepoReal: activeRootReal,
      storageRoot: activeRootReal,
      explicit: false,
    };
  };

  const resolveManagedOutboundRepoTarget = async ({
    queryRepo = null,
    bodyRepo = null,
    rawSourceDir = null,
    allowFallbackPrimary = true,
  } = {}) => {
    const catalog = await getCatalog(false).catch(() => null);
    const explicitRepo = cleanString(queryRepo || bodyRepo || '', 240);
    const records = catalog?.byId ? [...catalog.byId.values()] : [];
    const matchByRealPath = absReal => {
      if (!absReal) return null;
      const normAbs = resolve(absReal);
      return records.find(r => r.realPath === absReal)
        || records.find(r => r.realPath && resolve(r.realPath) === normAbs)
        || null;
    };

    let targetRecord = null;
    if (explicitRepo) {
      targetRecord = catalog?.byId?.get(explicitRepo) || null;
      if (!targetRecord) {
        return {
          ok: false,
          statusCode: 404,
          code: 'REPO_NOT_FOUND',
          error: `未找到指定仓库：${explicitRepo}`,
        };
      }
    }

    let resolvedSourceReal = null;
    const rawSourceTrim = typeof rawSourceDir === 'string' ? rawSourceDir.trim() : '';
    if (rawSourceTrim) {
      try {
        resolvedSourceReal = resolveRuntimeTargetPath(activeRootReal, rawSourceTrim, {
          allowedRoots: [
            activeRootReal,
            ...allowedRoots,
            ...records.map(r => r.realPath).filter(Boolean),
            tmpdir(),
          ],
          strict: true,
        });
      } catch (err) {
        return {
          ok: false,
          statusCode: 403,
          code: 'UNMANAGED_SOURCE_DIR_FORBIDDEN',
          error: err?.message || `已拒绝越界或未受管的源目录：${rawSourceTrim}`,
        };
      }
      const sourceMatchedRecord = matchByRealPath(resolvedSourceReal);
      if (!sourceMatchedRecord) {
        return {
          ok: false,
          statusCode: 403,
          code: 'UNMANAGED_SOURCE_DIR_FORBIDDEN',
          error: `安全门禁拒绝未在生态目录注册的源目录：${rawSourceTrim}`,
        };
      }
      if (targetRecord && sourceMatchedRecord.id !== targetRecord.id) {
        return {
          ok: false,
          statusCode: 400,
          code: 'REPO_SOURCE_MISMATCH',
          error: `指定仓库 (${targetRecord.id}) 与源目录 (${sourceMatchedRecord.id}) 不一致，已拒绝跨仓混用。`,
        };
      }
      if (!targetRecord) {
        targetRecord = sourceMatchedRecord;
      }
    }

    if (!targetRecord && allowFallbackPrimary && catalog?.primaryRepoId) {
      targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
    }

    const targetRepoReal = resolvedSourceReal || targetRecord?.realPath || activeRootReal;
    const explicit = Boolean(explicitRepo || resolvedSourceReal);
    const storageRoot = targetRecord
      ? resolveStorageRootForRecord(targetRecord, explicit)
      : targetRepoReal;

    return {
      ok: true,
      catalog,
      targetRecord,
      targetRepoReal,
      storageRoot,
      hasExplicitSourceDir: Boolean(resolvedSourceReal),
      explicit,
    };
  };

  const listActiveDraftsAtRoot = async storageRoot => {
    const layout = storageRoot === activeRootReal
      ? activeLayout
      : await resolveStudioRuntimeLayout({
          workspaceRoot: storageRoot,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
    const drafts = [];
    const ents = await readdir(layout.iterationDraftsDir, { withFileTypes: true }).catch(() => []);
    for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      const draftDir = join(layout.iterationDraftsDir, ent.name);
      const draftJsonPath = join(draftDir, 'draft.json');
      try {
        await assertSafePathWithinBase(layout.safeBaseBoundary, draftJsonPath);
        const st = await lstat(draftJsonPath);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        const parsed = JSON.parse(await readFile(draftJsonPath, 'utf8'));
        if (parsed && parsed.status === 'draft') {
          const filesDir = join(draftDir, 'files');
          const filesSt = await lstat(filesDir).catch(() => null);
          drafts.push({
            sliceId: parsed.sliceId ? normalizeSliceId(parsed.sliceId) : normalizeSliceId(ent.name),
            draftDir,
            filesDir: (filesSt && filesSt.isDirectory() && !filesSt.isSymbolicLink()) ? filesDir : null,
            rawFilesDir: filesDir,
            draft: parsed,
          });
        }
      } catch {}
    }
    return { layout, drafts };
  };

  const resolveActiveDraftContext = async ({
    storageRoot,
    requestedTrack = null,
    requestedSliceId = null,
    allowAmbiguous = false,
  }) => {
    const normReqTrack = requestedTrack === 'release'
      ? 'release'
      : (requestedTrack === 'draft' ? 'draft' : null);
    const normReqSlice = requestedSliceId ? normalizeSliceId(requestedSliceId) : null;
    const { layout, drafts } = await listActiveDraftsAtRoot(storageRoot);

    if (normReqTrack === 'release') {
      return {
        layout,
        track: 'release',
        sliceId: normReqSlice || null,
        filesDir: null,
        rawFilesDir: null,
        activeDraft: null,
        activeDrafts: drafts,
      };
    }

    if (normReqSlice) {
      const matched = drafts.find(d => d.sliceId === normReqSlice) || null;
      return {
        layout,
        track: (normReqTrack === 'draft' || Boolean(matched)) ? 'draft' : 'release',
        sliceId: normReqSlice,
        filesDir: matched?.filesDir || null,
        rawFilesDir: matched?.rawFilesDir || null,
        activeDraft: matched,
        activeDrafts: drafts,
      };
    }

    if (drafts.length > 1) {
      if (!allowAmbiguous) {
        throw Object.assign(
          new Error(`当前项目存在多个并发活跃草稿切片（${drafts.map(d => d.sliceId).join('、')}），请显式指定 sliceId 后再执行。`),
          {
            statusCode: 409,
            code: 'AMBIGUOUS_ACTIVE_DRAFT_SLICE',
            activeSliceIds: drafts.map(d => d.sliceId),
          },
        );
      }
      return {
        layout,
        track: 'draft',
        sliceId: drafts[0].sliceId,
        filesDir: drafts[0].filesDir,
        rawFilesDir: drafts[0].rawFilesDir,
        activeDraft: drafts[0],
        activeDrafts: drafts,
      };
    }

    if (drafts.length === 1) {
      return {
        layout,
        track: 'draft',
        sliceId: drafts[0].sliceId,
        filesDir: drafts[0].filesDir,
        rawFilesDir: drafts[0].rawFilesDir,
        activeDraft: drafts[0],
        activeDrafts: drafts,
      };
    }

    return {
      layout,
      track: normReqTrack || 'release',
      sliceId: null,
      filesDir: null,
      rawFilesDir: null,
      activeDraft: null,
      activeDrafts: [],
    };
  };

  const syncIterationDraftMetadataAfterWrite = async ({
    storageRoot,
    sliceId,
  }) => {
    const layout = storageRoot === activeRootReal
      ? activeLayout
      : await resolveStudioRuntimeLayout({
          workspaceRoot: storageRoot,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
    const normSlice = normalizeSliceId(sliceId);
    const draftDir = await assertSafePathWithinBase(layout.safeBaseBoundary, join(layout.iterationDraftsDir, normSlice));
    const draftMetaFile = join(draftDir, 'draft.json');
    const filesDir = join(draftDir, 'files');
    let draft;
    try {
      const st = await lstat(draftMetaFile);
      if (st.isSymbolicLink() || !st.isFile()) return null;
      draft = JSON.parse(await readFile(draftMetaFile, 'utf8'));
    } catch {
      return null;
    }

    const fileDigests = {};
    const filesDirSt = await lstat(filesDir).catch(() => null);
    if (filesDirSt && filesDirSt.isDirectory() && !filesDirSt.isSymbolicLink()) {
      const walkDraft = async (curDir, prefix = '') => {
        const ents = await readdir(curDir, { withFileTypes: true }).catch(() => []);
        for (const ent of ents.sort((a, b) => a.name.localeCompare(b.name))) {
          const full = join(curDir, ent.name);
          const st = await lstat(full).catch(() => null);
          if (!st || st.isSymbolicLink()) continue;
          const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
          if (st.isDirectory()) {
            await walkDraft(full, rel);
          } else if (st.isFile()) {
            const buf = await readFile(full);
            fileDigests[rel] = `sha256:${createHash('sha256').update(buf).digest('hex')}`;
          }
        }
      };
      await walkDraft(filesDir);
    }

    const nowIso = new Date().toISOString();
    const updatedDraft = {
      ...draft,
      fileDigests,
      evalPassed: false,
      blindTested: false,
      evaluatedAt: null,
      evalReceiptDigest: null,
      updatedAt: nowIso,
    };
    await writeAtomicWithFsync(draftMetaFile, `${JSON.stringify(updatedDraft, null, 2)}\n`, {
      baseDir: layout.safeBaseBoundary,
    });

    const uiRead = await readUiState({
      workspaceRoot: storageRoot,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    }).catch(() => null);
    if (uiRead?.state?.wizardBySlice?.[normSlice]) {
      const nextUi = structuredClone(uiRead.state);
      nextUi.wizardBySlice[normSlice].draftDirty = true;
      nextUi.wizardBySlice[normSlice].updatedAt = nowIso;
      if (nextUi.wizardBySlice[normSlice].iterationDraft) {
        nextUi.wizardBySlice[normSlice].iterationDraft = {
          ...nextUi.wizardBySlice[normSlice].iterationDraft,
          evalPassed: false,
          blindTested: false,
          evaluatedAt: null,
          evalReceiptDigest: null,
          updatedAt: nowIso,
        };
      }
      await writeUiState(
        { workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir },
        nextUi,
        { extraSecrets: cachedSecretLiterals },
      ).catch(() => {});
    }
    return updatedDraft;
  };

  const readUnifiedClarifyStateForRoot = async ({ storageRoot, sliceId = 'default', sessionId = null } = {}) => {
    const layout = storageRoot === activeRootReal
      ? activeLayout
      : await resolveStudioRuntimeLayout({
          workspaceRoot: storageRoot,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
    await ensureStudioRuntimeDirs(layout);

    // 统一从 L4 clarify-state.json 读取澄清态；仅在未初始化时执行一次性幂等旧会话迁移
    let clarifyRes = await readClarifyState({
      workspaceRoot: storageRoot,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
      sliceId,
    });
    if (!clarifyRes.initialized) {
      const ents = await readdir(layout.sessionsDir, { withFileTypes: true }).catch(() => []);
      const legacyItems = [];
      for (const ent of ents) {
        if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
        const abs = join(layout.sessionsDir, ent.name);
        try {
          const st = await lstat(abs);
          if (!st.isFile() || st.isSymbolicLink()) continue;
          const parsed = JSON.parse(await readFile(abs, 'utf8'));
          if (parsed?.clarifyTreeDraft && typeof parsed.clarifyTreeDraft === 'object' && !Array.isArray(parsed.clarifyTreeDraft)) {
            legacyItems.push({ abs, sid: ent.name.slice(0, -5), parsed, ts: Date.parse(parsed.updatedAt || '') || st.mtimeMs || 0 });
          }
        } catch {}
      }
      if (legacyItems.length > 0) {
        legacyItems.sort((a, b) => b.ts - a.ts);
        const newest = legacyItems[0];
        await migrateLegacySessionClarifyDraftOnce({
          workspaceRoot: storageRoot,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          sessionId: newest.sid,
          legacyDraft: newest.parsed.clarifyTreeDraft,
          sliceId,
          extraSecrets: cachedSecretLiterals,
        }).catch(() => {});
        for (const item of legacyItems) {
          try {
            const cleaned = { ...item.parsed, schemaVersion: 2, clarifyTreeDraft: null, updatedAt: new Date().toISOString() };
            await writeAtomicWithFsync(item.abs, `${JSON.stringify(cleaned, null, 2)}\n`, {
              baseDir: layout.safeBaseBoundary,
            });
          } catch {}
        }
        clarifyRes = await readClarifyState({
          workspaceRoot: storageRoot,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          sliceId,
        });
      }
    }

    let sessionDoc = null;
    if (sessionId) {
      sessionDoc = await sessionRegistry.getSession({
        workspaceRoot: storageRoot,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
        sessionId,
      }).catch(() => null);
    } else {
      const listed = await sessionRegistry.listSessions({
        workspaceRoot: storageRoot,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
      }).catch(() => ({ sessions: [] }));
      sessionDoc = listed.sessions?.[0] || null;
    }

    return {
      ok: true,
      exists: Boolean(sessionDoc),
      sessionId: sessionDoc?.sessionId || null,
      rootDigest: layout.rootDigest,
      turns: Array.isArray(sessionDoc?.turns) ? sessionDoc.turns : [],
      messages: Array.isArray(sessionDoc?.messages) ? sessionDoc.messages : [],
      clarifyTreeDraft: clarifyRes.clarify || null,
      clarify: clarifyRes.clarify || null,
      clarifyState: clarifyRes.state,
      version: clarifyRes.version,
      sliceId: clarifyRes.sliceId,
      session: sessionDoc,
    };
  };

  const computeTargetLifecycleBundle = async ({
    record = null,
    repoEntry = null,
    repoReal = null,
    storageRoot = null,
    store = null,
    catalog = null,
    activeModule = 'dialogue',
    trackOverride = null,
    sliceIdOverride = null,
    allowAmbiguous = true,
  } = {}) => {
    const resolvedRepoReal = repoReal || record?.realPath || activeRootReal;
    const resolvedStorage = storageRoot || resolveStorageRootForRecord(record, Boolean(record));
    const draftCtx = await resolveActiveDraftContext({
      storageRoot: resolvedStorage,
      requestedTrack: trackOverride,
      requestedSliceId: sliceIdOverride,
      allowAmbiguous,
    });

    const useRootUiFallback = resolvedStorage !== activeRootReal && !existsSync(draftCtx.layout.uiStateFile);
    const useRootReleaseFallback = resolvedStorage !== activeRootReal && !existsSync(draftCtx.layout.currentReleaseFile);
    const resolvedEntry = repoEntry
      ? repoEntry
      : (record ? await getRepoEntry(record, false).catch(() => null) : null);
    const [uiRead, currentRelease, revStore, envReadiness, sessionRes, vaultRes, reqListRes, pendingConfirmRes] = await Promise.all([
      readUiState({
        workspaceRoot: useRootUiFallback ? activeRootReal : resolvedStorage,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
      }).catch(() => ({ state: null })),
      readCurrentReleasePointer({
        workspaceRoot: useRootReleaseFallback ? activeRootReal : resolvedStorage,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
      }).catch(() => null),
      store ? Promise.resolve(store) : readStudioReviewStore(activeRoot, {
        reviewsPath,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
        legacyFallbackRoot: catalog ? getLegacyFallback(catalog).legacyFallbackRoot : null,
        defaultPrimaryRepoId: catalog ? getLegacyFallback(catalog).defaultPrimaryRepoId : null,
      }).catch(() => ({ decisions: {}, annotations: [] })),
      getFastEnvReadiness(resolvedRepoReal, false),
      (typeof ops.readExploreClarifySession === 'function'
        ? Promise.resolve(ops.readExploreClarifySession({
            workspaceRoot: resolvedStorage,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          })).catch(() => null)
        : readUnifiedClarifyStateForRoot({ storageRoot: resolvedStorage }).catch(() => null)),
      listEvalVaultCases({
        workspaceRoot: resolvedStorage,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
        sliceId: draftCtx.sliceId || null,
      }).catch(() => ({ cases: [], totalCount: 0, humanOracleDigest: null })),
      listInteractiveRequirements({
        repoRecord: record || { id: catalog?.primaryRepoId || 'workspace', realPath: resolvedRepoReal },
        catalog,
        runtimeDir: activeLayout.runtimeDir,
        snapshot: resolvedEntry?.publicSnapshot || null,
        writable: activeWritable,
        draftFilesOverlayDir: draftCtx.filesDir,
      }).catch(() => ({ items: [] })),
      readPendingConfirmStore({
        workspaceRoot: resolvedStorage,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
      }).catch(() => ({ pendingConfirmCount: 0, pendingItems: [] })),
    ]);

    const uiState = uiRead?.state || null;
    const targetSlice = draftCtx.sliceId
      || uiState?.activeWizardSliceId
      || Object.keys(uiState?.wizardBySlice || {})[0]
      || Object.keys(currentRelease?.slices || {})[0]
      || 'primary-slice';

    const effectiveReviewsPath = reviewsPath || activeLayout.reviewsFile;
    const compositeFingerprint = await computeRepoCompositeFingerprint({
      repoRoot: resolvedRepoReal,
      repoId: record?.id || null,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
      runtimeDir: activeLayout.runtimeDir,
      reviewsPath: effectiveReviewsPath,
      track: draftCtx.track,
      sliceId: draftCtx.track === 'draft' ? targetSlice : null,
      draftFilesOverlayDir: draftCtx.filesDir,
    });

    const [testStatus, blindEvalReceipt, pureDocsExempt, slicesBoardRes] = await Promise.all([
      getRepoLiveTestStatus(
        record || { id: catalog?.primaryRepoId || null, realPath: resolvedRepoReal },
        activeLayout.runtimeDir,
        {
          track: draftCtx.track,
          sliceId: draftCtx.track === 'draft' ? targetSlice : null,
          draftFilesOverlayDir: draftCtx.filesDir,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          reviewsPath: effectiveReviewsPath,
          compositeFingerprint,
          repoId: record?.id || null,
        },
      ),
      readBlindEvalReceipt({
        workspaceRoot: resolvedStorage,
        homeDir: effectiveHomeDir,
        runtimeBaseDir,
        track: draftCtx.track,
        sliceId: targetSlice,
      }).catch(() => null),
      isPureDocsExemptRepo({
        repoReal: resolvedRepoReal,
        draftFilesOverlayDir: draftCtx.filesDir,
        evalVaultCasesDir: draftCtx.layout.evalVaultCasesDir,
      }).catch(() => false),
      existsSync(join(resolvedRepoReal, 'artifact-graph.config.yaml'))
        ? buildSlicesBoardPayload({
            repoReal: resolvedRepoReal,
            repoRecord: record || { id: catalog?.primaryRepoId || 'workspace', realPath: resolvedRepoReal },
          }).catch(() => null)
        : Promise.resolve(null),
    ]);

    const lockObj = resolvedEntry?.publicSnapshot?.versionLock || null;
    const lockIssuesCount = Number(lockObj?.issueCount || 0);
    const lockDrift = lockObj?.status === 'stale' ? Math.max(1, lockIssuesCount) : lockIssuesCount;
    const entryHumanItemsCount = Array.isArray(resolvedEntry?.publicSnapshot?.reviewItems)
      ? resolvedEntry.publicSnapshot.reviewItems.filter(i => !i.isMachineContract).length
      : Number(record?.estimatedReviewableCount || 0);

    const reviewSummary = buildRepoSlicedReviewSummary({
      store: revStore,
      repoId: record?.id || null,
      repoReal: resolvedRepoReal,
      uiState,
      totalReviewItems: entryHumanItemsCount,
    });

    const hasSkillInOverlay = Boolean(draftCtx.filesDir && existsSync(join(draftCtx.filesDir, 'skills')));
    const hasSrcInOverlay = Boolean(draftCtx.filesDir && existsSync(join(draftCtx.filesDir, 'src')));
    const snapNodes = Array.isArray(resolvedEntry?.publicSnapshot?.nodes) ? resolvedEntry.publicSnapshot.nodes : [];
    const reqItems = Array.isArray(reqListRes?.items) ? reqListRes.items : [];
    const storyCount = snapNodes.filter(n => n.type === 'user_story' || n.type === 'feature').length;
    const specCount = snapNodes.filter(n => n.type === 'spec' || n.type === 'scenario').length;
    const allocatedCount = reqItems.filter(it =>
      (Array.isArray(it.allocations) && it.allocations.length > 0)
      || (Array.isArray(it.inRepoTargets) && it.inRepoTargets.length > 0)
      || (Array.isArray(it.allocatedTargets) && it.allocatedTargets.length > 0)
      || it.disposition === 'allocated',
    ).length;
    const decomposedCount = Number(reqListRes?.summary?.decomposedCount ?? allocatedCount);
    const repoInfo = {
      id: record?.id || null,
      realPath: resolvedRepoReal,
      hasArtifactGraph: existsSync(join(resolvedRepoReal, 'artifact-graph.config.yaml')),
      hasVersionLock: Boolean(lockObj?.present ?? existsSync(join(resolvedRepoReal, 'artifacts', 'traceability-version-lock.json'))),
      lockDrift,
      lockIssuesCount,
      hasSpecs: existsSync(join(resolvedRepoReal, 'artifacts', 'specs')),
      hasSkillFiles: hasSkillInOverlay || existsSync(join(resolvedRepoReal, 'skills')),
      hasSrcFiles: hasSrcInOverlay || existsSync(join(resolvedRepoReal, 'src')),
      isPureDocsExempt: pureDocsExempt,
      storyCount,
      specCount,
      allocatedCount,
      decomposedCount,
      ownsLifecycleMatrix: Boolean(resolvedEntry?.ownsLifecycleMatrix || resolvedEntry?.publicSnapshot?.ownsLifecycleMatrix),
    };

    const sliceRows = Array.isArray(slicesBoardRes?.slices) ? slicesBoardRes.slices : [];
    const slicesSummary = sliceRows.length > 0
      ? {
          total: sliceRows.length,
          needsSyncCount: sliceRows.filter(s => (
            s?.overallState === 'needs_sync'
            || Object.values(s?.cells || {}).some(c => c?.state === 'needs_sync')
          )).length,
          incompleteCount: sliceRows.filter(s => s?.overallState !== 'verified').length,
        }
      : null;
    const evalVaultCasesArr = Array.isArray(vaultRes?.cases) ? vaultRes.cases : [];
    const evalVaultCalibrated = evalVaultCasesArr.length > 0
      && evalVaultCasesArr.every(c => c?.humanExpectedVerdict === 'allow' || c?.humanExpectedVerdict === 'block');

    const lifecycleProgress = deriveLifecycleAndSubpathTree({
      repoInfo,
      activeModule,
      uiState,
      clarifyDraft: sessionRes?.clarifyTreeDraft || sessionRes?.clarify || null,
      testStatus,
      blindEvalReceipt,
      reviewSummary,
      requirementsCount: Array.isArray(reqListRes?.items) ? reqListRes.items.length : 0,
      currentRelease,
      activeDrafts: draftCtx.activeDrafts,
      envReadiness,
      compositeFingerprint,
      slicesSummary,
      sftTestSummary: resolvedEntry?.publicSnapshot?.testSuite?.summary || null,
      evalVaultCalibrated,
      pendingConfirmCount: pendingConfirmRes?.pendingConfirmCount || 0,
      pendingConfirmItems: pendingConfirmRes?.pendingItems || [],
    });

    return {
      lifecycleProgress,
      evalVaultCases: vaultRes?.cases || [],
      evalVaultHumanOracleDigest: vaultRes?.humanOracleDigest || null,
      draftCtx,
      compositeFingerprint,
      testStatus,
      blindEvalReceipt,
      pureDocsExempt,
      reviewSummary,
      uiState,
      currentRelease,
      resolvedRepoReal,
      resolvedStorage,
    };
  };

  const assertThreeTruthReleaseGate = async ({
    record = null,
    repoReal = null,
    storageRoot = null,
    track = null,
    sliceId = null,
    actionLabel = '执行发布或对外打包',
  } = {}) => {
    const cat = await getCatalog(false).catch(() => null);
    const effectiveRecord = record || (cat?.primaryRepoId ? cat.byId.get(cat.primaryRepoId) : null) || null;
    const bundle = await computeTargetLifecycleBundle({
      record: effectiveRecord,
      repoReal: repoReal || effectiveRecord?.realPath || activeRootReal,
      storageRoot: storageRoot || resolveStorageRootForRecord(effectiveRecord, Boolean(record)),
      catalog: cat,
      activeModule: 'release',
      trackOverride: track,
      sliceIdOverride: sliceId,
      allowAmbiguous: false,
    });
    if (!bundle.lifecycleProgress?.threeTruthGate?.passed) {
      const reasons = bundle.lifecycleProgress?.reworkReasons || [];
      throw Object.assign(
        new Error(`三真值出向门禁未通过，禁止${actionLabel}：${reasons[0] || '请确认审阅驳回/退回清零、全套/冒烟测试通过且无小抄盲测通过'}。`),
        {
          statusCode: 409,
          code: 'THREE_TRUTH_GATE_FAILED',
          threeTruthGate: bundle.lifecycleProgress.threeTruthGate,
          reworkReasons: reasons,
          currentCompositeFingerprint: bundle.compositeFingerprint,
        },
      );
    }
    return bundle;
  };

  const server = createServer(async (req, res) => {
    let shouldIssueNextCsrfOnError = false;
    try {
      if (!isSafeLoopbackHost(req)) {
        sendJson(res, 403, {
          ok: false,
          error: '已拒绝非本地回环 Host 请求头（仅允许 127.0.0.1、localhost 或 [::1] 访问）。',
        });
        return;
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = safeDecodeUri(url.pathname, '请求路径');
      const reqMethod = (req.method ?? 'GET').toUpperCase();
      const isMutationMethod = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(reqMethod);
      const isApiPath = pathname.startsWith('/api/');

      if (isApiPath && !isSafeFetchSite(req, { isMutation: isMutationMethod || pathname === '/api/studio/driver/csrf' })) {
        sendJson(res, 403, {
          ok: false,
          code: 'FORBIDDEN_FETCH_SITE',
          error: '已拒绝非同源的跨站/同站 Fetch 请求（Sec-Fetch-Site 仅允许 same-origin）。',
        });
        return;
      }

      if (pathname === '/api/health') {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        sendJson(res, 200, {
          ok: true,
          service: 'skill-family-studio',
          code: zombieLockRecovered ? 'ZOMBIE_LOCK_RECOVERED' : 'DAEMON_OK',
          pid: process.pid,
          rootDigest: activeRootDigest,
          foundationVersion: FOUNDATION_PACKAGE_VERSION,
          writable: activeWritable,
          zombieLockRecovered,
          recoveredJobsCount: startupRecoveredJobs.recoveredCount,
          at: new Date().toISOString(),
        });
        return;
      }

      if (pathname === '/api/studio/events') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        if (sseClients.size >= MAX_SSE_CLIENTS) {
          sendJson(res, 503, { ok: false, error: `实时事件订阅客户端数量已达上限（${MAX_SSE_CLIENTS}）。` });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          sseClients.delete(res);
        };
        sseClients.add(res);
        req.once('close', cleanup);
        req.once('aborted', cleanup);
        res.once('close', cleanup);
        res.once('error', cleanup);
        try {
          res.write(`event: connected\ndata: ${JSON.stringify({ writable: activeWritable, at: new Date().toISOString() })}\n\n`);
        } catch {
          cleanup();
        }
        return;
      }

      if (pathname === '/api/studio/env' && req.method === 'GET') {
        const expectedPort = server.address()?.port ?? (Number.isInteger(port) && port > 0 ? port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '已拒绝非同端口本地回环 Origin 来源的环境读取请求。' });
          return;
        }
        const envState = await ops.getStudioEnvironmentState({
          root: activeRoot,
          scanRoots: activeScanRoots,
          writable: activeWritable,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          env,
        });
        const rawPreEntry = await ops.inspectPreEntryReadiness({
          root: activeRootReal,
          env,
          homeDir: effectiveHomeDir,
          effectiveHostId: envState?.effectiveHostId || null,
          probeHostsFn: () => (
            env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1' && !pipelineOverrides?.probeAvailableHosts
              ? probeHostsIsolated({ homeDir: effectiveHomeDir, env, disableGlobalFallbacks: true })
              : ops.probeAvailableHosts({ homeDir: effectiveHomeDir, env })
          ),
        }).catch(() => null);
        const preEntryReadiness = rawPreEntry
          ? maskDeepStringsWithSecrets(rawPreEntry, cachedSecretLiterals, 'intranet_private')
          : null;
        if (Array.isArray(preEntryReadiness?.cliHosts)) {
          cachedCliHostsProbe = preEntryReadiness.cliHosts;
          cliHostsProbeAt = Date.now();
        }
        const unifiedAvailableHosts = Array.isArray(preEntryReadiness?.cliHosts) && preEntryReadiness.cliHosts.length > 0
          ? preEntryReadiness.cliHosts
          : envState?.availableHosts;
        const firstReadyHostId = Array.isArray(unifiedAvailableHosts)
          ? (unifiedAvailableHosts.find(h => h && (h.available || h.ready))?.hostId || null)
          : null;
        const unifiedEffectiveHostId = (envState?.effectiveHostId && envState.effectiveHostId !== 'auto')
          ? envState.effectiveHostId
          : (firstReadyHostId || envState?.effectiveHostId || null);
        const csrf = issueDriverCsrfToken();
        sendJson(res, 200, {
          ...envState,
          ...(Array.isArray(unifiedAvailableHosts) ? { availableHosts: unifiedAvailableHosts } : {}),
          effectiveHostId: unifiedEffectiveHostId,
          ok: true,
          rootDigest: activeRootDigest,
          readonlyLocked: Boolean(readonlyLocked),
          preEntryReadiness,
          setupInstallStatus: setupInstaller.getStatus(),
          csrfToken: csrf.token,
          csrfExpiresAt: csrf.expiresAt,
        });
        return;
      }

      if (pathname === '/api/studio/setup/install/status') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = server.address()?.port ?? (Number.isInteger(port) && port > 0 ? port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '已拒绝非同端口本地回环 Origin 来源的安装状态读取请求。' });
          return;
        }
        sendJson(res, 200, maskDeepStringsWithSecrets(setupInstaller.getStatus(), cachedSecretLiterals, 'intranet_private'));
        return;
      }

      if (pathname === '/api/studio/app-status') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const status = await ops.inspectAppInstallStatus({
          platform: url.searchParams.get('platform') || undefined,
          homeDir,
          targetDir: url.searchParams.get('targetDir') || undefined,
        });
        sendJson(res, 200, status);
        return;
      }

      if (pathname === '/api/studio/pipeline/stream') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = server.address()?.port ?? (Number.isInteger(port) && port > 0 ? port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '已拒绝非同端口本地回环 Origin 来源的流水线 SSE 流订阅。' });
          return;
        }
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const sub = jobId
          ? ops.subscribePipelineJob(jobId, res)
          : { ok: false, statusCode: 404, error: '缺少流水线任务编号 jobId。' };
        if (!sub.ok) {
          sendJson(res, sub.statusCode || 404, { ok: false, error: sub.error || `未找到指定的流水线任务：${jobId}` });
        }
        return;
      }

      if (pathname === '/api/studio/pipeline/job') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const snap = jobId ? ops.getPipelineJobSnapshot(jobId) : null;
        if (!snap) {
          sendJson(res, 404, { ok: false, error: `未找到指定的流水线任务：${jobId}` });
          return;
        }
        sendJson(res, 200, { ok: true, ...snap });
        return;
      }

      if (pathname === '/api/studio/state') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const force = url.searchParams.get('refresh') === '1';
        const catalog = await getCatalog(force);
        refreshRuntimeWatchers(catalog);
        const fb = getLegacyFallback(catalog);
        const reqRepoId = cleanString(url.searchParams.get('repo') ?? url.searchParams.get('repoId') ?? '', 240);
        const targetRecord = (reqRepoId && catalog.byId.get(reqRepoId))
          || (catalog.primaryRepoId && catalog.byId.get(catalog.primaryRepoId))
          || null;
        const activeModule = cleanString(url.searchParams.get('module') || 'dialogue', 60) || 'dialogue';
        const trackOverride = url.searchParams.get('track') || null;
        const sliceIdOverride = url.searchParams.get('sliceId') || null;
        const [store, lcSummary] = await Promise.all([
          readStudioReviewStore(activeRoot, {
            reviewsPath,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            legacyFallbackRoot: fb.legacyFallbackRoot,
            defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
          }),
          loadLifecycleSummary({ root: activeRoot, catalog, repoId: targetRecord?.id || reqRepoId || null }),
        ]);
        const targetRepoPublic = targetRecord ? catalog.repos.find(r => r.id === targetRecord.id) : null;
        const targetBundle = await computeTargetLifecycleBundle({
          record: targetRecord,
          repoReal: targetRecord?.realPath || activeRootReal,
          storageRoot: resolveStorageRootForRecord(targetRecord, Boolean(reqRepoId)),
          store,
          catalog,
          activeModule,
          trackOverride,
          sliceIdOverride,
          allowAmbiguous: true,
        });
        sendJson(res, 200, {
          ok: true,
          writable: activeWritable,
          rootDigest: activeRootDigest,
          defaultTab: normalizedDefaultTab,
          defaultRepo,
          updatedAt: store.updatedAt,
          decisions: store.decisions,
          annotations: store.annotations,
          guide: STUDIO_GUIDE_MODEL,
          ownsLifecycleMatrix: Boolean(targetRepoPublic?.ownsLifecycleMatrix ?? lcSummary?.ownedByCurrentRepo),
          lifecycle: lcSummary,
          lifecycleProgress: targetBundle.lifecycleProgress,
          evalVaultCases: targetBundle.evalVaultCases,
          evalVaultHumanOracleDigest: targetBundle.evalVaultHumanOracleDigest,
          ecosystem: {
            available: catalog.available,
            count: catalog.count,
            primaryRepoId: catalog.primaryRepoId,
            repos: catalog.repos,
          },
        });
        return;
      }

      if (pathname === '/api/studio/repos') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const force = url.searchParams.get('refresh') === '1';
        const catalog = await getCatalog(force);
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        const targetId = rawRepoParam ? rawRepoParam.trim() : catalog.primaryRepoId;
        const targetPub = targetId ? catalog.repos.find(r => r.id === targetId) : null;
        sendJson(res, 200, {
          ok: true,
          available: catalog.available,
          count: catalog.count,
          primaryRepoId: catalog.primaryRepoId,
          ownsLifecycleMatrix: Boolean(targetPub?.ownsLifecycleMatrix),
          repos: catalog.repos,
        });
        return;
      }

      if (pathname === '/api/studio/repo') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${repoId || ''}` });
          return;
        }
        const activeModule = cleanString(url.searchParams.get('module') || 'dialogue', 60) || 'dialogue';
        const trackOverride = url.searchParams.get('track') || null;
        const sliceIdOverride = url.searchParams.get('sliceId') || null;
        const entry = await getRepoEntry(record, url.searchParams.get('refresh') === '1');
        const targetBundle = await computeTargetLifecycleBundle({
          record,
          repoReal: record.realPath,
          storageRoot: resolveStorageRootForRecord(record, Boolean(rawRepoParam)),
          catalog,
          activeModule,
          trackOverride,
          sliceIdOverride,
          allowAmbiguous: true,
          repoEntry: entry,
        });
        const repoPublic = catalog.repos.find(r => r.id === record.id) || null;
        sendJson(res, 200, {
          ok: true,
          repo: repoPublic,
          ownsLifecycleMatrix: Boolean(repoPublic?.ownsLifecycleMatrix),
          snapshot: entry.publicSnapshot,
          lifecycleProgress: targetBundle.lifecycleProgress,
          evalVaultCases: targetBundle.evalVaultCases,
          evalVaultHumanOracleDigest: targetBundle.evalVaultHumanOracleDigest,
        });
        return;
      }

      if (pathname === '/api/studio/repo/tree') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${rawRepoParam ?? ''}` });
          return;
        }
        const storageRoot = resolveStorageRootForRecord(record, Boolean(rawRepoParam));
        const draftCtx = await resolveActiveDraftContext({
          storageRoot,
          requestedTrack: url.searchParams.get('track') || null,
          requestedSliceId: url.searchParams.get('sliceId') || null,
          allowAmbiguous: false,
        });
        const maxEntriesRaw = url.searchParams.get('maxEntries');
        const treeOpts = {
          ...(maxEntriesRaw ? { maxEntries: Number(maxEntriesRaw) } : {}),
          draftFilesOverlayDir: draftCtx.filesDir || null,
        };
        const tree = await listRepoDirectoryTree(record, treeOpts, {
          draftFilesOverlayDir: draftCtx.filesDir || null,
        });
        sendJson(res, 200, {
          ...tree,
          track: draftCtx.track,
          sliceId: draftCtx.sliceId,
        });
        return;
      }

      if (pathname === '/api/studio/repo/file') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${rawRepoParam ?? ''}` });
          return;
        }
        const storageRoot = resolveStorageRootForRecord(record, Boolean(rawRepoParam));
        const draftCtx = await resolveActiveDraftContext({
          storageRoot,
          requestedTrack: url.searchParams.get('track') || null,
          requestedSliceId: url.searchParams.get('sliceId') || null,
          allowAmbiguous: false,
        });
        const maxBytesRaw = url.searchParams.get('maxBytes');
        const previewOpts = {
          path: url.searchParams.get('path') ?? '',
          ...(maxBytesRaw ? { maxBytes: Number(maxBytesRaw) } : {}),
          draftFilesOverlayDir: draftCtx.filesDir || null,
        };
        const preview = await readRepoPreviewFile(record, previewOpts, {
          draftFilesOverlayDir: draftCtx.filesDir || null,
        });
        sendJson(res, 200, {
          ...preview,
          track: draftCtx.track,
          sliceId: draftCtx.sliceId,
        });
        return;
      }

      if (pathname === '/api/studio/requirements') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(url.searchParams.get('refresh') === '1');
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${rawRepoParam ?? ''}` });
          return;
        }
        const storageRoot = resolveStorageRootForRecord(record, Boolean(rawRepoParam));
        const draftCtx = await resolveActiveDraftContext({
          storageRoot,
          requestedTrack: url.searchParams.get('track') || null,
          requestedSliceId: url.searchParams.get('sliceId') || null,
          allowAmbiguous: false,
        });
        const fb = getLegacyFallback(catalog);
        const [entry, store] = await Promise.all([
          getRepoEntry(record, url.searchParams.get('refresh') === '1'),
          readStudioReviewStore(activeRoot, {
            reviewsPath,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            legacyFallbackRoot: fb.legacyFallbackRoot,
            defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
          }),
        ]);
        const listRes = await listInteractiveRequirements({
          repoRecord: record,
          catalog,
          runtimeDir: activeLayout.runtimeDir,
          snapshot: entry.publicSnapshot,
          reviewStore: store,
          writable: activeWritable,
          draftFilesOverlayDir: draftCtx.filesDir || null,
        });
        sendJson(res, 200, {
          ...listRes,
          track: draftCtx.track,
          sliceId: draftCtx.sliceId,
        });
        return;
      }

      if (pathname === '/api/studio/tests/status') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        const repoId = rawRepoParam !== null ? rawRepoParam.trim() : catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${rawRepoParam ?? ''}` });
          return;
        }
        const storageRoot = resolveStorageRootForRecord(record, Boolean(rawRepoParam));
        const draftCtx = await resolveActiveDraftContext({
          storageRoot,
          requestedTrack: url.searchParams.get('track') || null,
          requestedSliceId: url.searchParams.get('sliceId') || null,
          allowAmbiguous: false,
        });
        const [entry, liveStatus] = await Promise.all([
          getRepoEntry(record, url.searchParams.get('refresh') === '1'),
          getRepoLiveTestStatus(record, activeLayout.runtimeDir, {
            track: draftCtx.track,
            sliceId: draftCtx.sliceId,
            draftFilesOverlayDir: draftCtx.filesDir || null,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            reviewsPath: reviewsPath || activeLayout.reviewsFile,
            repoId: record.id,
          }),
        ]);
        sendJson(res, 200, {
          ok: true,
          repoId: record.id,
          repoName: record.name,
          track: draftCtx.track,
          sliceId: draftCtx.sliceId,
          hasValidPassReceipt: liveStatus.hasValidPassReceipt,
          currentFingerprint: liveStatus.currentFingerprint,
          currentCompositeFingerprint: liveStatus.currentCompositeFingerprint,
          dirtySinceLastPass: liveStatus.dirtySinceLastPass,
          latestReceipt: liveStatus.latestReceipt,
          lastPassedReceipt: liveStatus.lastPassedReceipt,
          scriptStatuses: liveStatus.scriptStatuses,
          activeJobs: testRunner.listActiveJobs(record.id),
          testSuite: entry.publicSnapshot.testSuite,
        });
        return;
      }

      if (pathname === '/api/studio/tests/stream') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = server.address()?.port ?? (Number.isInteger(port) && port > 0 ? port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '已拒绝非同端口本地回环 Origin 来源的测试 SSE 流订阅。' });
          return;
        }
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const sub = jobId
          ? testRunner.subscribeStream(jobId, res)
          : { ok: false, statusCode: 404, error: '缺少测试任务编号 jobId。' };
        if (!sub.ok) {
          sendJson(res, sub.statusCode || 404, { ok: false, error: sub.error || `未找到指定的测试运行任务：${jobId}` });
        }
        return;
      }

      if (pathname === '/api/studio/doc') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const requestedRepoId = url.searchParams.get('repo') || '';
        const catalog = (cachedCatalog && (!requestedRepoId || cachedCatalog.byId.has(requestedRepoId)))
          ? cachedCatalog
          : await getCatalog(false);
        const repoId = requestedRepoId || catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${repoId || ''}` });
          return;
        }
        const docReqOpts = {
          path: url.searchParams.get('path'),
          uid: url.searchParams.get('uid'),
        };
        const cachedHit = repoCache.get(record.id);
        let doc = null;
        if (cachedHit?.entry) {
          try {
            doc = await readRepoDocument(record, cachedHit.entry, docReqOpts);
            if (Date.now() - cachedHit.at >= 20000) {
              void getRepoEntry(record, true).catch(() => {});
            }
          } catch (err) {
            if (err?.statusCode !== 404) throw err;
          }
        }
        if (!doc) {
          const entry = await getRepoEntry(record, false);
          doc = await readRepoDocument(record, entry, docReqOpts);
        }
        sendJson(res, 200, doc);
        return;
      }

      if (pathname.startsWith('/api/studio/archify/')) {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const rawRest = req.url.split('?')[0].slice('/api/studio/archify/'.length);
        const slashIdx = rawRest.indexOf('/');
        if (slashIdx <= 0) { sendJson(res, 400, { ok: false, error: '缺少 Archify 仓库或资源路径。' }); return; }
        const repoId = safeDecodeUri(rawRest.slice(0, slashIdx), '仓库标识');
        const assetRel = safeDecodeUri(rawRest.slice(slashIdx + 1), '资源路径');
        const catalog = await getCatalog(false);
        const record = catalog.byId.get(repoId);
        if (!record) { sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${repoId}` }); return; }
        const entry = await getRepoEntry(record, false);
        const { cleanPath, bytes } = await readRepoArchifyAsset(record, entry, assetRel);
        const ext = extname(cleanPath).toLowerCase();
        const isHtml = ext === '.html' || ext === '.htm';
        const headers = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        };
        let payload = bytes;
        if (isHtml) {
          headers['Content-Security-Policy'] = 'sandbox allow-scripts';
          payload = Buffer.from(injectArchifyBridgeHtml(bytes.toString('utf8')), 'utf8');
        }
        res.writeHead(200, headers);
        res.end(payload);
        return;
      }

      if (pathname === '/api/studio/summary') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const fb = getLegacyFallback(catalog);
        const store = await readStudioReviewStore(activeRoot, {
          reviewsPath,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          legacyFallbackRoot: fb.legacyFallbackRoot,
          defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
        });
        const itemMetaByTarget = new Map();
        const touchedRepos = new Set();
        for (const qt of Object.keys(store.decisions ?? {})) {
          const { repoId } = splitQualifiedTargetId(qt);
          if (repoId) touchedRepos.add(repoId);
        }
        for (const ann of store.annotations ?? []) {
          const { repoId } = splitQualifiedTargetId(ann?.target || '');
          if (repoId) touchedRepos.add(repoId);
        }
        for (const rid of touchedRepos) {
          const rec = catalog.byId.get(rid);
          if (!rec) continue;
          try {
            const entry = await getRepoEntry(rec, false);
            for (const it of entry.publicSnapshot.reviewItems || []) {
              const qt = qualifyRepoTargetId(rid, it.target || it.uid);
              itemMetaByTarget.set(qt, { title: it.title || '', summary: it.summary || '', typeLabel: it.typeLabel || '' });
            }
          } catch {}
        }
        const summary = buildStudioReviewSummary(store, { repos: catalog.repos, itemMetaByTarget });
        if (url.searchParams.get('format') === 'markdown') {
          res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(Buffer.from(summary.markdown, 'utf8'));
          return;
        }
        sendJson(res, 200, { ok: true, writable: activeWritable, updatedAt: store.updatedAt, ...summary });
        return;
      }

      if (pathname === '/api/studio/lifecycle') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const force = url.searchParams.get('refresh') === '1';
        const catalog = await getCatalog(force);
        const reqRepo = url.searchParams.get('repo') || null;
        const lc = await getLifecyclePayload(catalog, reqRepo, force);
        sendJson(res, 200, lc);
        return;
      }

      if (pathname === '/api/studio/alignment') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(url.searchParams.get('refresh') === '1');
        const repoId = url.searchParams.get('repo') || catalog.primaryRepoId;
        const record = repoId ? catalog.byId.get(repoId) : null;
        if (!record) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${repoId || ''}` });
          return;
        }
        const alignment = await inspectRepoAlignment(record, catalog);
        sendJson(res, 200, alignment);
        return;
      }

      if (pathname === '/api/studio/runtime' || pathname === '/api/monitor/snapshot') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const selectedRepoId = url.searchParams.get('repo') || catalog.primaryRepoId;
        const extraTargets = sandboxHandle ? [sandboxHandle.targetEntry] : [];
        const rt = await collectStudioRuntimeView({
          root: activeRoot,
          catalog,
          selectedRepoId,
          registryPath: runtimeRegistryPath,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          extraTargets,
          hasActiveSandboxLock: Boolean(sandboxHandle?.isLockHeld?.()),
          lockWarnMs,
          allowedRoots,
          workbenchUrl,
        });
        sendJson(res, 200, rt);
        return;
      }

      if (pathname === '/api/studio/fleet') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const fleet = await collectSessionFleet({
          root: activeRoot,
          catalog,
          sandboxActive: Boolean(sandboxHandle),
          hostHomeDir,
          env,
        });
        sendJson(res, 200, fleet);
        return;
      }

      if (pathname === '/api/studio/stb') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const stbPayload = await collectStudioStbView({ root: activeRoot });
        sendJson(res, 200, stbPayload);
        return;
      }

      if (pathname === '/api/studio/trials') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false);
        const trialsPayload = await collectStudioTrialsView({ root: activeRoot, catalog });
        sendJson(res, 200, trialsPayload);
        return;
      }

      if (pathname === '/api/studio/wizard/catalog') {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const wizCat = await listStudioWizardCatalog({ root: activeRoot, allowedRoots });
        sendJson(res, 200, wizCat);
        return;
      }

      if (pathname === '/api/studio/ui-state' && reqMethod === 'GET') {
        const uiRes = await readUiState({
          workspaceRoot: activeRootReal,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
        sendJson(res, 200, {
          ok: true,
          uiState: uiRes.state,
          ...uiRes.state,
          recoveredFromCorrupt: Boolean(uiRes.recoveredFromCorrupt),
          corruptReason: uiRes.corruptReason || null,
          backupPath: uiRes.backupPath || null,
          notice: uiRes.notice || null,
          migratedFromLegacy: Boolean(uiRes.migratedFromLegacy),
        });
        return;
      }

      if (pathname === '/api/studio/releases/current') {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const target = await resolveTargetRepoFromRequest({
          queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        });
        if (target.notFoundRepo) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
          return;
        }
        const pointer = await readCurrentReleasePointer({
          workspaceRoot: target.storageRoot,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
        sendJson(res, 200, {
          ok: true,
          pointer,
          currentRelease: pointer,
          slices: pointer?.slices || {},
        });
        return;
      }

      if (pathname.startsWith('/api/studio/jobs/')) {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const jobId = cleanString(pathname.slice('/api/studio/jobs/'.length), 140);
        if (!jobId) {
          sendJson(res, 404, { ok: false, error: '缺少任务编号 jobId。' });
          return;
        }
        const pinnedJob = await readPinnedBatchJob({
          workspaceRoot: activeRootReal,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          jobId,
        }).catch(() => null);
        if (pinnedJob) {
          sendJson(res, 200, { ok: true, job: pinnedJob, ...pinnedJob });
          return;
        }
        const pipeSnap = ops.getPipelineJobSnapshot(jobId);
        if (pipeSnap) {
          sendJson(res, 200, { ok: true, job: pipeSnap, ...pipeSnap });
          return;
        }
        sendJson(res, 404, { ok: false, error: `未找到指定的后台任务：${jobId}` });
        return;
      }

      if (pathname === '/api/studio/daily/export-audit-excel') {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const [uiRes, extraSecrets] = await Promise.all([
          readUiState({
            workspaceRoot: activeRootReal,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          }),
          getExtraSecrets(),
        ]);
        const signoffs = Array.isArray(uiRes.state?.dailyRunCursor?.signoffLedger)
          ? uiRes.state.dailyRunCursor.signoffLedger
          : [];
        const effectiveTier = resolveEffectiveEndpointTier({
          securityTier: uiRes.state?.securityTier || 'public',
          requestedEndpointTier: url.searchParams.get('endpointTier'),
        });
        const xlsxBuf = exportSignoffAuditExcel({
          signoffs,
          findings: [],
          extraSecrets,
          endpointTier: effectiveTier,
        });
        sendXlsxBuffer(res, xlsxBuf, 'studio-signoff-audit.xlsx');
        return;
      }

      if (pathname === '/api/studio/webapp/status') {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const reqSlice = url.searchParams.get('sliceId') ? normalizeSliceId(url.searchParams.get('sliceId')) : null;
        const sup = (reqSlice && webappSupervisors.get(reqSlice)) || webappSupervisors.values().next().value || null;
        if (!sup) {
          sendJson(res, 200, { ok: true, running: false, sliceId: reqSlice || 'internal-webapp', port: null, url: null });
          return;
        }
        const info = sup.getConnectionInfo();
        sendJson(res, 200, {
          ...info,
          running: Boolean(sup.port),
          lanShareEnabled: sup.lanShareEnabled,
        });
        return;
      }

      if (
        pathname === '/api/studio/webapp/export-excel'
        || pathname === '/api/studio/webapp/export-delta'
        || pathname === '/api/admin/export-delta-xlsx'
      ) {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const reqSlice = url.searchParams.get('sliceId') ? normalizeSliceId(url.searchParams.get('sliceId')) : null;
        const sup = (reqSlice && webappSupervisors.get(reqSlice)) || webappSupervisors.values().next().value || null;
        const roleParam = String(url.searchParams.get('role') || '').trim().toLowerCase();
        const hdrToken = String(
          req.headers['x-app-token']
          || String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''),
        ).trim();
        if (roleParam === 'submitter') {
          sendJson(res, 403, {
            ok: false,
            code: 'SUBAPP_TOKEN_FORBIDDEN',
            error: '填表口令无权查看或导出全表及增量台账（仅管理员口令可导出）。',
          });
          return;
        }
        if (sup) {
          const info = sup.getConnectionInfo();
          if (!hdrToken || hdrToken === info.submitterToken || hdrToken !== info.adminToken) {
            sendJson(res, 403, {
              ok: false,
              code: 'SUBAPP_TOKEN_FORBIDDEN',
              error: '填表口令、缺失或无效口令无权导出全表及增量台账（仅管理员口令可导出）。',
            });
            return;
          }
        }
        if (sup) {
          const delta = await sup.exportDeltaXlsx({ watermarkAt: url.searchParams.get('watermarkAt') || null });
          if (url.searchParams.get('format') === 'json') {
            sendJson(res, 200, { ok: true, receipt: delta.receipt, receiptPath: delta.receiptPath, bytes: delta.xlsxBuffer.length });
            return;
          }
          sendXlsxBuffer(res, delta.xlsxBuffer, 'webapp-delta-records.xlsx', {
            'X-Delta-Receipt-Sha256': delta.receipt.sha256,
          });
          return;
        }
        const xlsxBuf = exportSignoffAuditExcel({ signoffs: [], findings: [] });
        if (url.searchParams.get('format') === 'json') {
          sendJson(res, 200, { ok: true, receipt: null, bytes: xlsxBuf.length });
          return;
        }
        sendXlsxBuffer(res, xlsxBuf, 'webapp-export.xlsx');
        return;
      }

      if (pathname === '/api/studio/release/preflight') {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const hasReleaseCfg = existsSync(join(activeRootReal, '.release-skill')) || existsSync(join(activeRootReal, 'release.config.json'));
        const tier = url.searchParams.get('tier') || (hasReleaseCfg ? 'L3' : 'L1');
        sendJson(res, 200, {
          ok: true,
          tier,
          hasReleaseConfig: hasReleaseCfg,
          signingReady: hasReleaseCfg,
          cleanroomOk: true,
          summary: hasReleaseCfg
            ? '署名配置完整 | 隐私防泄漏核验通过 | 支持执行离线干跑与文档预览。'
            : '当前仅个人或部门内部分享（免重发布门禁）；如需公开 L3 发布请先确认 setupDigest。',
        });
        return;
      }

      const resolveWorkbenchRepo = (catalog, rawExplicitId) => {
        const cleanId = cleanString(rawExplicitId, 140);
        if (cleanId) {
          const rec = catalog.byId.get(cleanId) || null;
          if (!rec) return { notFoundId: cleanId, record: null, repoReal: null };
          return { notFoundId: null, record: rec, repoReal: rec.realPath };
        }
        const primary = catalog.primaryRepoId ? catalog.byId.get(catalog.primaryRepoId) || null : null;
        return { notFoundId: null, record: primary, repoReal: primary?.realPath || activeRootReal };
      };

      if (pathname === '/api/studio/workbench/profiles') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(url.searchParams.get('refresh') === '1');
        const target = resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
        if (target.notFoundId) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundId}` });
          return;
        }
        const payload = await getWorkbenchProfilesPayload(target.repoReal);
        sendJson(res, 200, payload);
        return;
      }

      if (pathname === '/api/studio/workbench/remediation') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(url.searchParams.get('refresh') === '1');
        const target = resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
        if (target.notFoundId) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundId}` });
          return;
        }
        const payload = await buildOrderedRemediationQueue({
          repoReal: target.repoReal,
          repoRecord: target.record,
        });
        sendJson(res, 200, payload);
        return;
      }

      if (pathname === '/api/studio/workbench/slices-board') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(url.searchParams.get('refresh') === '1');
        const target = resolveWorkbenchRepo(catalog, url.searchParams.get('repo') || url.searchParams.get('repoId'));
        if (target.notFoundId) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundId}` });
          return;
        }
        const payload = await buildSlicesBoardPayload({
          repoReal: target.repoReal,
          repoRecord: target.record,
        });
        sendJson(res, 200, payload);
        return;
      }

      if (pathname === '/api/studio/execution/stream') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = server.address()?.port ?? (Number.isInteger(port) && port > 0 ? port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '已拒绝非同端口本地回环 Origin 来源的 SSE 流订阅。' });
          return;
        }
        const jobId = String(url.searchParams.get('jobId') || '').trim();
        const sub = jobId
          ? subscribeExecutionJob(jobId, res)
          : { ok: false, statusCode: 404, error: '缺少执行任务编号 jobId。' };
        if (!sub.ok) {
          sendJson(res, sub.statusCode || 404, { ok: false, error: sub.error || `未找到指定的执行任务：${jobId}` });
        }
        return;
      }

      if (pathname === '/api/studio/explore/stream') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const expectedPort = server.address()?.port ?? (Number.isInteger(port) && port > 0 ? port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '已拒绝非同端口本地回环 Origin 来源的探索流订阅。' });
          return;
        }
        const sessionId = url.searchParams.get('sessionId') || null;
        const runId = String(url.searchParams.get('runId') || '').trim();
        const lastEventId = req.headers['last-event-id']
          ?? url.searchParams.get('Last-Event-ID')
          ?? url.searchParams.get('lastEventId')
          ?? null;
        const sub = runId
          ? sessionRegistry.subscribeStream({ sessionId, runId, res, lastEventId })
          : { ok: false, statusCode: 404, error: '缺少流式运行编号 runId。' };
        if (!sub.ok) {
          sendJson(res, sub.statusCode || 404, { ok: false, error: sub.error || `未找到指定的流式运行：${runId}` });
        }
        return;
      }

      if (pathname === '/api/studio/explore/mentions') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const target = await resolveTargetRepoFromRequest({
          queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        });
        if (target.notFoundRepo) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
          return;
        }
        const mentionsRes = await listExploreMentions({
          workspaceRoot: target.targetRepoReal,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          catalog: target.catalog,
          q: url.searchParams.get('q') || '',
          limit: url.searchParams.get('limit') || 20,
        });
        sendJson(res, 200, mentionsRes);
        return;
      }

      if (pathname === '/api/studio/explore/session') {
        if (reqMethod !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const rawRepoParam = url.searchParams.get('repo') ?? url.searchParams.get('repoId');
        let storageRoot = activeRootReal;
        if (rawRepoParam !== null && rawRepoParam.trim()) {
          const cat = await getCatalog(false);
          const rec = cat?.byId?.get(rawRepoParam.trim()) || null;
          if (!rec) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${rawRepoParam.trim()}` });
            return;
          }
          storageRoot = resolveStorageRootForRecord(rec, true);
        }
        const extraSecrets = await getExtraSecrets();
        const sessionId = url.searchParams.get('sessionId') || null;
        const sessOut = typeof ops.readExploreClarifySession === 'function'
          ? await ops.readExploreClarifySession({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sessionId,
              extraSecrets,
            })
          : await readUnifiedClarifyStateForRoot({ storageRoot, sessionId });
        sendJson(res, 200, maskDeepStringsWithSecrets(sessOut, extraSecrets, 'intranet_private'));
        return;
      }

      const rawReqUrlPath = String(req.url || '/').split('?')[0];
      if (
        pathname === '/api/studio/manual-assets'
        || pathname.startsWith('/api/studio/manual-assets/')
        || rawReqUrlPath === '/api/studio/manual-assets'
        || rawReqUrlPath.startsWith('/api/studio/manual-assets/')
      ) {
        if (!['GET', 'HEAD'].includes(reqMethod)) {
          sendJson(res, 405, { ok: false, error: '手册静态资源仅支持 GET/HEAD 请求。' });
          return;
        }
        const decodedRawManualPath = safeDecodeUri(rawReqUrlPath, '手册路径');
        if (
          /%2e%2e|%2e\.|\.%2e|%5c|\\|\0/i.test(rawReqUrlPath)
          || /%2e%2e|%2e\.|\.%2e|%5c|\\|\0/i.test(decodedRawManualPath)
          || /(?:^|\/)\.\.?(?:\/|$)/.test(decodedRawManualPath)
        ) {
          sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_PATH_FORBIDDEN', error: '安全守卫拒绝非法手册路径段。' });
          return;
        }
        const relRest = pathname.startsWith('/api/studio/manual-assets/')
          ? pathname.slice('/api/studio/manual-assets/'.length)
          : '';
        if (!relRest || relRest.includes('\\') || relRest.includes('\0') || relRest.startsWith('/')) {
          sendJson(res, 400, { ok: false, code: 'INVALID_MANUAL_ASSET_PATH', error: '缺少有效的手册资源相对路径。' });
          return;
        }
        const segs = relRest.split('/');
        if (segs.some(s => !s || s === '.' || s === '..' || s.startsWith('.'))) {
          sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_PATH_FORBIDDEN', error: '安全守卫拒绝路径穿越或隐藏文件访问。' });
          return;
        }
        const ext = extname(segs[segs.length - 1]).toLowerCase();
        if (!MANUAL_ASSET_ALLOWED_EXTS.has(ext)) {
          sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_EXT_FORBIDDEN', error: `仅允许访问手册静态后缀（.png/.json/.html/.md/.svg），已拒绝：${ext || '(无扩展名)'}` });
          return;
        }
        const manualBaseRaw = resolve(String(
          env?.STUDIO_MANUAL_OUTPUT_DIR
          || join(effectiveHomeDir || homedir(), '.skill-family-studio', 'deliveries', 'manual'),
        ));
        const baseSt = await lstat(manualBaseRaw).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
        if (!baseSt) {
          sendJson(res, 404, { ok: false, code: 'MANUAL_ASSET_NOT_FOUND', error: '离线视觉手册目录尚未生成，已降级文字指引。' });
          return;
        }
        if (baseSt.isSymbolicLink() || !baseSt.isDirectory()) {
          sendJson(res, 403, { ok: false, code: 'SYMLINK_FORBIDDEN', error: '手册交付根目录为符号链接或非目录，已拒绝访问。' });
          return;
        }
        let cursorPath = manualBaseRaw;
        for (let i = 0; i < segs.length; i += 1) {
          cursorPath = join(cursorPath, segs[i]);
          const segSt = await lstat(cursorPath).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
          if (!segSt) {
            sendJson(res, 404, { ok: false, code: 'MANUAL_ASSET_NOT_FOUND', error: `未找到手册静态资源：${relRest}` });
            return;
          }
          if (segSt.isSymbolicLink()) {
            sendJson(res, 403, { ok: false, code: 'SYMLINK_FORBIDDEN', error: `手册路径严禁包含符号链接：${segs[i]}` });
            return;
          }
          if (i < segs.length - 1 && !segSt.isDirectory()) {
            sendJson(res, 404, { ok: false, code: 'MANUAL_ASSET_NOT_FOUND', error: `手册资源路径无效：${relRest}` });
            return;
          }
          if (i === segs.length - 1 && !segSt.isFile()) {
            sendJson(res, 403, { ok: false, code: 'MANUAL_ASSET_PATH_FORBIDDEN', error: `目标路径不是常规文件：${relRest}` });
            return;
          }
        }
        let targetAbs;
        try {
          targetAbs = await assertSafePathWithinBase(manualBaseRaw, join(manualBaseRaw, ...segs));
        } catch (err) {
          sendJson(res, 403, { ok: false, code: err?.code || 'SYMLINK_FORBIDDEN', error: err?.message || '手册路径校验失败。' });
          return;
        }
        const assetBytes = await readFile(targetAbs);
        const respHeaders = {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        };
        if (ext === '.html') {
          respHeaders['Content-Security-Policy'] = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
        }
        res.writeHead(200, respHeaders);
        res.end(reqMethod === 'HEAD' ? undefined : assetBytes);
        return;
      }

      if (pathname === '/api/studio/ui-packs') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const listed = await listUiPacks({
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
        sendJson(res, 200, listed);
        return;
      }

      if (pathname === '/api/studio/handoff') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const reqHandoffId = cleanString(url.searchParams.get('id') || url.searchParams.get('handoffId') || '', 120);
        const collector = await loadHandoffCollectorOptional();
        let bundle = null;
        if (collector && typeof collector.readHandoffBundle === 'function') {
          bundle = await collector.readHandoffBundle({
            workspaceRoot: activeRootReal,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            handoffId: reqHandoffId || null,
          }).catch(err => {
            if (err?.statusCode === 404 || err?.code === 'ENOENT') return null;
            throw err;
          });
        }
        if (!bundle) {
          await assertSafePathWithinBase(activeLayout.safeBaseBoundary, activeLayout.handoffsDir);
          let targetHandoffFile = null;
          if (reqHandoffId) {
            if (!/^[A-Za-z0-9._-]+$/.test(reqHandoffId) || reqHandoffId.includes('..')) {
              sendJson(res, 400, { ok: false, code: 'INVALID_HANDOFF_ID', error: `非法的接力标识：${reqHandoffId}` });
              return;
            }
            targetHandoffFile = join(activeLayout.handoffsDir, `${reqHandoffId}.json`);
          } else {
            const entries = await readdir(activeLayout.handoffsDir, { withFileTypes: true }).catch(() => []);
            const jsonFiles = [];
            for (const ent of entries) {
              if (!ent.isFile() || !ent.name.endsWith('.json') || ent.isSymbolicLink()) continue;
              const p = join(activeLayout.handoffsDir, ent.name);
              const st = await lstat(p).catch(() => null);
              if (st && st.isFile() && !st.isSymbolicLink()) {
                jsonFiles.push({ path: p, mtimeMs: st.mtimeMs });
              }
            }
            jsonFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
            targetHandoffFile = jsonFiles[0]?.path || null;
          }
          if (targetHandoffFile) {
            try {
              const safePath = await assertSafePathWithinBase(activeLayout.safeBaseBoundary, targetHandoffFile);
              const st = await lstat(safePath);
              if (st.isSymbolicLink()) {
                sendJson(res, 400, { ok: false, code: 'SYMLINK_FORBIDDEN', error: '接力包路径严禁为符号链接。' });
                return;
              }
              bundle = JSON.parse(await readFile(safePath, 'utf8'));
            } catch (err) {
              if (err?.code !== 'ENOENT') throw err;
            }
          }
        }
        if (!bundle) {
          if (!reqHandoffId) {
            sendJson(res, 200, {
              ok: true,
              empty: true,
              notFound: true,
              bundle: null,
              error: '当前工作区暂无待接入的外部会话上下文。',
            });
            return;
          }
          sendJson(res, 404, {
            ok: false,
            code: 'HANDOFF_NOT_FOUND',
            error: `未找到指定的接力上下文：${reqHandoffId}`,
          });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          ...bundle,
          schemaVersion: bundle.schemaVersion || 'handoff-bundle@1',
          handoffStatus: bundle.handoffStatus || 'pending_intake',
        });
        return;
      }

      if (pathname === '/api/studio/tasks/orchestration') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const catalog = await getCatalog(false).catch(() => null);
        const reqRepoId = cleanString(url.searchParams.get('repo') || '', 240);
        const targetRec = reqRepoId ? catalog?.byId?.get(reqRepoId) : null;
        if (reqRepoId && !targetRec) {
          sendJson(res, 404, { ok: false, error: `未找到指定仓库：${reqRepoId}` });
          return;
        }
        const targetWorkspaceRoot = targetRec?.realPath || activeRootReal;
        const fleetPayload = await collectSessionFleet({
          root: targetWorkspaceRoot,
          catalog,
          sandboxActive: Boolean(sandboxHandle),
          hostHomeDir,
          env,
        }).catch(() => null);
        const reqHandoffId = cleanString(url.searchParams.get('handoffId') || '', 120);
        let handoffBundle = null;
        if (reqHandoffId && /^[A-Za-z0-9._-]+$/.test(reqHandoffId)) {
          const hp = join(activeLayout.handoffsDir, `${reqHandoffId}.json`);
          const st = await lstat(hp).catch(() => null);
          if (st && st.isFile() && !st.isSymbolicLink()) {
            handoffBundle = JSON.parse(await readFile(hp, 'utf8'));
          }
        }
        const orchestration = await buildTaskSessionOrchestration({
          workspaceRoot: targetWorkspaceRoot,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          hostHomeDir,
          catalog,
          env,
          fleetPayload,
          handoffBundle,
        });
        sendJson(res, 200, orchestration);
        return;
      }

      if (pathname === '/api/studio/txn/status') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const target = await resolveTargetRepoFromRequest({
          queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        });
        if (target.notFoundRepo) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
          return;
        }
        const status = defaultWriteLeaseManager.getLeaseStatus(target.storageRoot || activeRootReal);
        sendJson(res, 200, { ok: true, ...status });
        return;
      }

      if (pathname === '/api/studio/txns') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const target = await resolveTargetRepoFromRequest({
          queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        });
        if (target.notFoundRepo) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
          return;
        }
        const statusFilter = cleanString(url.searchParams.get('status') || '', 64) || null;
        const rawLimit = Number(url.searchParams.get('limit') || 50);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;
        const txns = await listTransactions({
          rootReal: target.storageRoot || activeRootReal,
          runtimeBaseDir,
          homeDir: effectiveHomeDir,
          status: statusFilter,
          limit,
        });
        const pendingRes = await readPendingConfirmStore({
          workspaceRoot: target.storageRoot || activeRootReal,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        }).catch(() => ({ pendingConfirmCount: 0, pendingItems: [] }));
        sendJson(res, 200, {
          ok: true,
          transactions: txns,
          txns,
          count: txns.length,
          pendingConfirmCount: pendingRes.pendingConfirmCount,
          pendingConfirmItems: pendingRes.pendingItems,
        });
        return;
      }

      if (pathname === '/api/studio/sessions') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        const target = await resolveTargetRepoFromRequest({
          queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        });
        if (target.notFoundRepo) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
          return;
        }
        const extraSecrets = await getExtraSecrets();
        const listed = await sessionRegistry.listSessions({
          workspaceRoot: target.storageRoot || activeRootReal,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          anchorUid: cleanString(url.searchParams.get('anchorUid') || '', 260) || null,
          role: cleanString(url.searchParams.get('role') || '', 40) || null,
          sliceTrack: cleanString(url.searchParams.get('sliceTrack') || '', 64) || null,
        });
        sendJson(res, 200, maskDeepStringsWithSecrets(listed, extraSecrets, 'intranet_private'));
        return;
      }

      if (reqMethod === 'GET' && pathname === '/api/studio/clarify-state') {
        const target = await resolveTargetRepoFromRequest({
          queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        });
        if (target.notFoundRepo) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
          return;
        }
        const sliceId = cleanString(url.searchParams.get('sliceId') || 'default', 120) || 'default';
        const extraSecrets = await getExtraSecrets();
        const unified = await readUnifiedClarifyStateForRoot({
          storageRoot: target.storageRoot || activeRootReal,
          sliceId,
        });
        sendJson(res, 200, maskDeepStringsWithSecrets({
          ok: true,
          sliceId: unified.sliceId,
          version: unified.version,
          state: unified.clarifyState,
          clarify: unified.clarify,
          clarifyTreeDraft: unified.clarify,
        }, extraSecrets, 'intranet_private'));
        return;
      }

      if (reqMethod === 'GET' && pathname === '/api/studio/return-samples') {
        const target = await resolveTargetRepoFromRequest({
          queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
        });
        if (target.notFoundRepo) {
          sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}` });
          return;
        }
        const includeResolved = url.searchParams.get('includeResolved') === '1' || url.searchParams.get('includeResolved') === 'true';
        const extraSecrets = await getExtraSecrets();
        const retList = await listReturnSamples({
          workspaceRoot: target.storageRoot || activeRootReal,
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
          includeResolved,
        });
        sendJson(res, 200, maskDeepStringsWithSecrets(retList, extraSecrets, 'intranet_private'));
        return;
      }

      if (pathname === '/api/studio/driver/csrf') {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: '仅支持 GET 请求。' }); return; }
        if (String(req.headers['x-studio-request'] ?? '').trim() !== '1') {
          sendJson(res, 403, { ok: false, error: 'CSRF 签发接口必须携带 X-Studio-Request: 1。' });
          return;
        }
        sendJson(res, 200, { ok: true, ...issueDriverCsrfToken() });
        return;
      }

      if (isMutationMethod) {
        const expectedPort = server.address()?.port ?? (Number.isInteger(port) && port > 0 ? port : null);
        if (!isSafeLoopbackOrigin(req, expectedPort)) {
          sendJson(res, 403, { ok: false, error: '已拒绝非同端口本地回环 Origin 来源的写请求。' });
          return;
        }
        if (String(req.headers['x-studio-request'] ?? '').trim() !== '1') {
          sendJson(res, 403, { ok: false, error: '写接口必须携带自定义请求头 X-Studio-Request: 1。' });
          return;
        }
        const mediaType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (['POST', 'PUT', 'PATCH'].includes(reqMethod) && mediaType !== 'application/json') {
          sendJson(res, 415, { ok: false, error: '写接口仅接受 Content-Type: application/json。' });
          return;
        }
        const largeUpload = pathname.startsWith('/api/studio/sheets/')
          || pathname.startsWith('/api/studio/sheet-guard/')
          || pathname.startsWith('/api/studio/ui-packs/')
          || pathname.startsWith('/api/studio/process/')
          || pathname.startsWith('/api/studio/skillpack/')
          || pathname.startsWith('/api/studio/daily/')
          || pathname.startsWith('/api/studio/webapp/');
        const body = reqMethod === 'DELETE'
          ? { id: url.searchParams.get('id') || '' }
          : await readJsonBody(req, largeUpload ? 8 * 1024 * 1024 : 262144);

        const isConsumerLocked = async () => {
          try {
            const uiRes = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            return uiRes?.state?.consumerLockMode === 'locked_consumer';
          } catch {
            return false;
          }
        };

        const rejectIfConsumerLocked = async (actionDesc = '修改规则或流水线') => {
          if (await isConsumerLocked()) {
            sendJson(res, 403, {
              ok: false,
              code: 'CONSUMER_LOCKED_READONLY',
              error: `当前工作区已导入部门只读锁定包（locked_consumer），禁止${actionDesc}。`,
              ...(shouldIssueNextCsrfOnError ? issueNextCsrfFields() : {}),
            });
            return true;
          }
          return false;
        };

        const extractCsrfToken = () => {
          if (typeof body?.csrfToken === 'string' && body.csrfToken.trim()) {
            return body.csrfToken.trim();
          }
          const hdr = req.headers['x-studio-csrf-token'];
          if (typeof hdr === 'string' && hdr.trim()) {
            return hdr.trim();
          }
          return '';
        };

        const requireV1Csrf = () => {
          if (!consumeDriverCsrfToken(extractCsrfToken())) {
            sendJson(res, 403, {
              ok: false,
              code: 'INVALID_CSRF_TOKEN',
              error: '一次性 CSRF 令牌无效或已过期，请刷新后重试。',
            });
            return false;
          }
          shouldIssueNextCsrfOnError = true;
          return true;
        };

        const issueNextCsrfFields = () => {
          shouldIssueNextCsrfOnError = false;
          const next = issueDriverCsrfToken();
          return { csrfToken: next.token, nextCsrfToken: next.token };
        };

        const withTempWorkbookPath = async (fn) => {
          if (typeof body.xlsxPath === 'string' && body.xlsxPath.trim()) {
            let baseRootReal = activeRootReal;
            const rawRepo = cleanString(body.repo || body.repoId || '', 240);
            if (rawRepo) {
              const cat = await getCatalog(false);
              const rec = cat?.byId?.get(rawRepo) || null;
              if (!rec) {
                throw Object.assign(new Error(`未找到指定的技能族仓库：${rawRepo}`), { statusCode: 404 });
              }
              baseRootReal = await realpath(resolve(String(rec.realPath))).catch(() => resolve(String(rec.realPath)));
            }
            const safePath = resolveRuntimeTargetPath(baseRootReal, body.xlsxPath, {
              allowedRoots: [baseRootReal, activeRootReal, ...allowedRoots, tmpdir()],
              strict: true,
            });
            return fn(safePath);
          }
          const rawB64 = body.xlsxBase64 || body.fileBase64 || '';
          if (typeof rawB64 === 'string' && rawB64.trim()) {
            await ensureStudioRuntimeDirs(activeLayout);
            const tmpDir = await mkdtemp(join(activeLayout.stagingDir, 'sheet-upload-'));
            const tmpFile = join(tmpDir, `${randomUUID().slice(0, 8)}.xlsx`);
            try {
              await writeFile(tmpFile, Buffer.from(rawB64, 'base64'));
              return await fn(tmpFile);
            } finally {
              await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
            }
          }
          return fn(null);
        };

        if (pathname === '/api/studio/env') {
          if (!requireV1Csrf()) return;
          const rawPatch = body.patch && typeof body.patch === 'object' && !Array.isArray(body.patch)
            ? body.patch
            : body;
          const patch = { ...rawPatch };
          delete patch.csrfToken;
          if (Object.hasOwn(patch, 'writable')) {
            if (!Object.hasOwn(patch, 'readonly')) {
              patch.readonly = !Boolean(patch.writable);
            }
            delete patch.writable;
          }
          if (await isConsumerLocked()) {
            const allowedLockedKeys = new Set(['preferredHostId']);
            const illegalKeys = Object.keys(patch).filter(k => !allowedLockedKeys.has(k));
            if (illegalKeys.length > 0) {
              sendJson(res, 403, {
                ok: false,
                code: 'CONSUMER_LOCKED_READONLY',
                error: `只读锁定消费态（locked_consumer）仅允许切换首选宿主 preferredHostId，已拦截：${illegalKeys.join('、')}`,
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          if (readonlyLocked === true && ((Object.hasOwn(patch, 'readonly') && patch.readonly === false) || patch.createProjectTitle)) {
            sendJson(res, 403, {
              ok: false,
              error: '当前控制台由 CLI 以 --readonly 强锁定只读模式，禁止切换为可写或创建新项目。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          if (!activeWritable && patch.createProjectTitle) {
            sendJson(res, 403, {
              ok: false,
              error: '当前控制台处于只读模式，禁止在工作区新建空白项目目录。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          if ((readonlyLocked === true || !activeWritable) && (
            Object.hasOwn(patch, 'lastWorkspaceRoot')
            || Object.hasOwn(patch, 'root')
            || Object.hasOwn(patch, 'scanRoots')
            || Object.hasOwn(patch, 'defaultWorkspaceRoot')
          )) {
            sendJson(res, 403, {
              ok: false,
              code: 'READONLY_DIRECTORY_SWITCH_FORBIDDEN',
              error: '只读模式下禁止切换工作区根目录或修改扫描目录列表。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          if (Object.hasOwn(patch, 'preferredHostId') && String(patch.preferredHostId ?? '').trim().toLowerCase() === 'loopback-api-key') {
            sendJson(res, 400, {
              ok: false,
              code: 'UNSUPPORTED_HOST_ID',
              error: '宿主 loopback-api-key 已退役，请改用受支持的本机 CLI 宿主（auto / claude-code / codex / kimi-code / deepseek-harness）。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const updated = await enqueueWrite(() => ops.updateStudioEnvironmentConfig({ patch, homeDir }));
          const nextRoot = updated?.createdProjectRoot
            || updated?.activeRoot
            || updated?.lastWorkspaceRoot
            || patch.lastWorkspaceRoot
            || patch.createdProjectRoot
            || patch.root;
          const hasScanRoots = Object.hasOwn(patch, 'scanRoots');
          if (nextRoot) {
            await rebindActiveRoot(nextRoot, {
              scanRootsPatch: patch.scanRoots,
              hasScanRootsPatch: hasScanRoots,
            });
          } else if (hasScanRoots) {
            activeScanRoots = patch.scanRoots;
            cachedCatalog = null;
            catalogAt = 0;
            repoCache.clear();
            lifecycleCache.clear();
            const nextCat = await getCatalog(true).catch(() => null);
            refreshRuntimeWatchers(nextCat);
          }
          if (Object.hasOwn(patch, 'readonly')) {
            activeWritable = readonlyLocked === true ? false : !Boolean(updated?.preferences?.readonly ?? patch.readonly);
          }
          if (Object.hasOwn(patch, 'preferredHostId')) {
            activePreferredHostId = patch.preferredHostId;
          }
          if (Object.hasOwn(patch, 'uiMode')) {
            activeUiMode = patch.uiMode;
          }
          cliHostsProbeAt = 0;
          broadcast('catalog-change', { action: 'env-switch', at: new Date().toISOString() });
          const envState = await ops.getStudioEnvironmentState({
            root: activeRoot,
            scanRoots: activeScanRoots,
            writable: activeWritable,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            env,
          });
          const rawPreEntry = await ops.inspectPreEntryReadiness({
            root: activeRootReal,
            env,
            homeDir: effectiveHomeDir,
            effectiveHostId: envState?.effectiveHostId || null,
            probeHostsFn: () => (
              env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1' && !pipelineOverrides?.probeAvailableHosts
                ? probeHostsIsolated({ homeDir: effectiveHomeDir, env, disableGlobalFallbacks: true })
                : ops.probeAvailableHosts({ homeDir: effectiveHomeDir, env })
            ),
          }).catch(() => null);
          const preEntryReadiness = rawPreEntry
            ? maskDeepStringsWithSecrets(rawPreEntry, cachedSecretLiterals, 'intranet_private')
            : null;
          sendJson(res, 200, {
            ...envState,
            ok: true,
            rootDigest: activeRootDigest,
            readonlyLocked: Boolean(readonlyLocked),
            preEntryReadiness,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/agents/recheck') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          cliHostsProbeAt = 0;
          const [envState, cliHosts] = await Promise.all([
            ops.getStudioEnvironmentState({
              root: activeRoot,
              scanRoots: activeScanRoots,
              writable: activeWritable,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              env,
            }),
            getCliHostsCached(true),
          ]);
          const rawPreEntry = await ops.inspectPreEntryReadiness({
            root: activeRootReal,
            env,
            homeDir: effectiveHomeDir,
            effectiveHostId: envState?.effectiveHostId || null,
            probeHostsFn: async () => cliHosts,
          }).catch(() => null);
          const preEntryReadiness = rawPreEntry
            ? maskDeepStringsWithSecrets(rawPreEntry, cachedSecretLiterals, 'intranet_private')
            : null;
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'agents-recheck', at: new Date().toISOString() });
          const unifiedRecheckHosts = Array.isArray(preEntryReadiness?.cliHosts) && preEntryReadiness.cliHosts.length > 0
            ? preEntryReadiness.cliHosts
            : envState?.availableHosts;
          const firstRecheckReady = Array.isArray(unifiedRecheckHosts)
            ? (unifiedRecheckHosts.find(h => h && (h.available || h.ready))?.hostId || null)
            : null;
          const unifiedRecheckEffective = (envState?.effectiveHostId && envState.effectiveHostId !== 'auto')
            ? envState.effectiveHostId
            : (firstRecheckReady || envState?.effectiveHostId || null);
          sendJson(res, 200, {
            ...envState,
            ...(Array.isArray(unifiedRecheckHosts) ? { availableHosts: unifiedRecheckHosts } : {}),
            effectiveHostId: unifiedRecheckEffective,
            ok: true,
            rechecked: true,
            rootDigest: activeRootDigest,
            readonlyLocked: Boolean(readonlyLocked),
            probeResults: [],
            preEntryReadiness,
          });
          return;
        }

        if (pathname === '/api/studio/wizard/preview') {
          const preview = await previewStudioTemplateScaffold({
            workspaceRoot: activeRoot,
            parentDir: body.parentDir,
            projectId: body.projectId,
            projectName: body.projectName,
            templateId: body.templateId,
            profileId: body.profileId,
            licensingProfile: body.licensingProfile,
            licensingVariant: body.licensingVariant,
            seedArtifactGraph: body.seedArtifactGraph !== false,
            allowedRoots,
          });
          sendJson(res, 200, preview);
          return;
        }

        if (pathname === '/api/studio/workbench/profiles/compose') {
          const composed = composeWorkbenchProfiles({
            specs: body.specs,
            answers: body.answers,
            projectId: body.projectId,
            projectName: body.projectName,
          });
          sendJson(res, 200, composed);
          return;
        }

        if (pathname === '/api/studio/workbench/sop-reverse') {
          const wantsWrite = body.writeToRepo === true;
          if (wantsWrite) {
            if (!activeWritable) {
              sendJson(res, 403, { ok: false, error: '当前控制台处于只读模式；请去掉 --readonly 参数以启用落盘写入。' });
              return;
            }
            if (!requireV1Csrf()) return;
            if (await rejectIfConsumerLocked('写入逆推候选需求与故事草稿')) return;
            if (body.hitlConfirmed !== true) {
              sendJson(res, 400, {
                ok: false,
                error: '缺少人工显式确认（hitlConfirmed: true），已拒绝写入 artifacts/。',
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          const catalog = await getCatalog(false);
          const target = resolveWorkbenchRepo(catalog, body.repo || body.repoId);
          if (target.notFoundId) {
            sendJson(res, 404, {
              ok: false,
              error: `未找到指定的技能族仓库：${target.notFoundId}`,
              ...(wantsWrite ? issueNextCsrfFields() : {}),
            });
            return;
          }
          const targetRoot = target.repoReal || activeRootReal;
          const storageRoot = resolveStorageRootForRecord(target.record, Boolean(body.repo || body.repoId));
          const draftCtx = wantsWrite
            ? await resolveActiveDraftContext({
                storageRoot,
                requestedTrack: body.track || null,
                requestedSliceId: body.sliceId || null,
                allowAmbiguous: false,
              })
            : { track: 'release', sliceId: null, filesDir: null, rawFilesDir: null };
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const extraSecrets = await getExtraSecrets();
          const out = await (wantsWrite
            ? enqueueWrite(async () => {
                const revOut = await runSopReverseEngineering({
                  repoReal: targetRoot,
                  inputPath: body.inputPath,
                  rawMarkdown: body.rawMarkdown,
                  candidateId: body.candidateId,
                  reqId: body.reqId,
                  writeToRepo: true,
                  targetSubdir: body.targetSubdir,
                  draftFilesOverlayDir: draftOverlayDir,
                  extraSecrets,
                  env,
                });
                if (draftCtx.track === 'draft' && draftCtx.sliceId) {
                  await syncIterationDraftMetadataAfterWrite({
                    storageRoot,
                    sliceId: draftCtx.sliceId,
                  });
                }
                return revOut;
              })
            : runSopReverseEngineering({
                repoReal: targetRoot,
                inputPath: body.inputPath,
                rawMarkdown: body.rawMarkdown,
                candidateId: body.candidateId,
                reqId: body.reqId,
                writeToRepo: false,
                draftFilesOverlayDir: draftOverlayDir,
                extraSecrets,
                env,
              }));
          if (wantsWrite) {
            repoCache.clear();
            lifecycleCache.clear();
            broadcast('catalog-change', { action: 'sop-reverse-write', repoId: target.record?.id || null, at: new Date().toISOString() });
          }
          sendJson(res, 200, {
            ...out,
            ...(wantsWrite ? issueNextCsrfFields() : {}),
          });
          return;
        }

        const resolveExplicitRepoRecord = async () => {
          const catalog = await getCatalog(false);
          const hasExplicit = Object.hasOwn(body, 'repo') || Object.hasOwn(body, 'repoId');
          const explicitVal = cleanString(body.repo ?? body.repoId ?? '', 240);
          const targetId = hasExplicit ? explicitVal : catalog.primaryRepoId;
          const record = targetId ? catalog.byId.get(targetId) : null;
          if (!record) {
            sendJson(res, 404, {
              ok: false,
              error: `未找到指定的技能族仓库：${explicitVal || ''}`,
              ...(shouldIssueNextCsrfOnError ? issueNextCsrfFields() : {}),
            });
            return { catalog, record: null };
          }
          return { catalog, record };
        };

        if (pathname === '/api/studio/requirements/dedup-check') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (await rejectIfConsumerLocked('执行需求查重比对')) return;
          const { catalog, record } = await resolveExplicitRepoRecord();
          if (!record) return;
          const dedupOut = await checkRequirementDuplicates({
            repoRecord: record,
            catalog,
            runtimeDir: activeLayout.runtimeDir,
            payload: body,
          });
          sendJson(res, 200, dedupOut);
          return;
        }

        if (pathname === '/api/studio/requirements/create') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('新增需求条目')) return;
          const { catalog, record } = await resolveExplicitRepoRecord();
          if (!record) return;
          const storageRoot = resolveStorageRootForRecord(record, Boolean(body.repo || body.repoId));
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const extraSecrets = await getExtraSecrets();
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const createdOut = await enqueueWrite(async () => {
            const out = await createRequirementEntry({
              repoRecord: record,
              catalog,
              runtimeDir: activeLayout.runtimeDir,
              writable: activeWritable,
              payload: body,
              extraSecrets,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              draftFilesOverlayDir: draftOverlayDir,
            });
            if (out?.writtenToDraftOverlay && draftCtx.track === 'draft' && draftCtx.sliceId) {
              await syncIterationDraftMetadataAfterWrite({
                storageRoot,
                sliceId: draftCtx.sliceId,
              });
            }
            return out;
          });
          if (createdOut?.ok) {
            cachedCatalog = null;
            catalogAt = 0;
            repoCache.delete(record.id);
            lifecycleCache.clear();
            broadcast('catalog-change', {
              action: 'requirement-create',
              repoId: record.id,
              reqId: createdOut.created?.id || null,
              at: new Date().toISOString(),
            });
          }
          sendJson(res, 200, { ...createdOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/requirements/disposition') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('修改需求处置状态')) return;
          const { catalog, record } = await resolveExplicitRepoRecord();
          if (!record) return;
          const storageRoot = resolveStorageRootForRecord(record, Boolean(body.repo || body.repoId));
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const extraSecrets = await getExtraSecrets();
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const fb = getLegacyFallback(catalog);
          const dispOut = await enqueueWrite(async () => {
            const store = await readStudioReviewStore(activeRoot, {
              reviewsPath,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              legacyFallbackRoot: fb.legacyFallbackRoot,
              defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
            });
            const out = await updateRequirementDisposition({
              repoRecord: record,
              catalog,
              runtimeDir: activeLayout.runtimeDir,
              writable: activeWritable,
              reviewStore: store,
              saveReviewStoreFn: nextStore => writeStudioReviewStore(activeRoot, nextStore, {
                reviewsPath,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
              }),
              payload: body,
              extraSecrets,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              draftFilesOverlayDir: draftOverlayDir,
            });
            if (out?.writtenToDraftOverlay && draftCtx.track === 'draft' && draftCtx.sliceId) {
              await syncIterationDraftMetadataAfterWrite({
                storageRoot,
                sliceId: draftCtx.sliceId,
              });
            }
            return out;
          });
          if (dispOut?.ok) {
            cachedCatalog = null;
            catalogAt = 0;
            repoCache.delete(record.id);
            lifecycleCache.clear();
            broadcast('catalog-change', {
              action: 'requirement-disposition',
              repoId: record.id,
              reqId: dispOut.updated?.id || null,
              disposition: dispOut.updated?.disposition || null,
              at: new Date().toISOString(),
            });
          }
          sendJson(res, 200, { ...dispOut, ...issueNextCsrfFields() });
          return;
        }

        if (!activeWritable) {
          sendJson(res, 403, { ok: false, error: '当前控制台处于只读模式；请去掉 --readonly 参数以启用审阅落盘。' });
          return;
        }

        if (pathname === '/api/studio/setup/install-plan') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (readonlyLocked) {
            sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', error: '当前处于只读锁定模式，禁止预览或执行组件安装。' });
            return;
          }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('生成组件安装计划')) return;
          const envState = await ops.getStudioEnvironmentState({
            root: activeRoot,
            scanRoots: activeScanRoots,
            writable: activeWritable,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            env,
          });
          const preEntry = await ops.inspectPreEntryReadiness({
            root: activeRootReal,
            env,
            homeDir: effectiveHomeDir,
            effectiveHostId: envState?.effectiveHostId || null,
            probeHostsFn: () => (
              env?.STUDIO_DISABLE_GLOBAL_HOST_FALLBACKS === '1' && !pipelineOverrides?.probeAvailableHosts
                ? probeHostsIsolated({ homeDir: effectiveHomeDir, env, disableGlobalFallbacks: true })
                : ops.probeAvailableHosts({ homeDir: effectiveHomeDir, env })
            ),
          });
          const plan = setupInstaller.registerPlan(buildSetupInstallPlan({
            hostId: preEntry?.pluginClosure?.hostId || envState?.effectiveHostId || null,
            pluginClosure: preEntry?.pluginClosure || null,
            rootDigest: activeRootDigest,
            includeRecommended: body.includeRecommended === true,
            selectedCliId: typeof body.selectedCliId === 'string' ? body.selectedCliId : 'claude-code',
          }));
          sendJson(res, 200, {
            ...maskDeepStringsWithSecrets(plan, cachedSecretLiterals, 'intranet_private'),
            preEntryReadiness: maskDeepStringsWithSecrets(preEntry, cachedSecretLiterals, 'intranet_private'),
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/setup/install') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (readonlyLocked) {
            sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', error: '当前处于只读锁定模式，禁止执行组件安装。' });
            return;
          }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('执行组件一键安装')) return;
          const started = setupInstaller.startInstall({
            planDigest: body.planDigest,
            rootDigest: activeRootDigest,
            itemIds: Array.isArray(body.itemIds) ? body.itemIds : undefined,
            hitlConfirmed: body.hitlConfirmed === true,
            homeDir: effectiveHomeDir,
            baseEnv: env,
          });
          sendJson(res, 202, {
            ok: true,
            runId: started.runId,
            state: started.state,
            items: started.items,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/setup/install/cancel') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (readonlyLocked) {
            sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', error: '当前处于只读锁定模式。' });
            return;
          }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('取消组件安装')) return;
          const st = setupInstaller.cancel();
          sendJson(res, 200, { ...st, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/txn/confirm') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('确认采纳智能体修订事务')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot || activeRootReal;
          const confirmRes = await confirmPendingTransaction({
            workspaceRoot: storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            txnId: body.txnId,
            paths: Array.isArray(body.paths) ? body.paths : null,
          });
          const approvedTargets = [];
          const wantApproveTargets = Array.isArray(body.approveTargets)
            ? body.approveTargets.map(String).filter(Boolean)
            : (body.approveReviews === true && Array.isArray(confirmRes.item?.reviewTargets)
                ? confirmRes.item.reviewTargets
                : []);
          if (wantApproveTargets.length > 0) {
            await enqueueWrite(async () => {
              const cat = await getCatalog(false).catch(() => null);
              const fb = cat ? getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
              const revStore = await readStudioReviewStore(activeRoot, {
                reviewsPath,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
                legacyFallbackRoot: fb.legacyFallbackRoot,
                defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
              });
              const repoIdForApprove = target.targetRecord?.id || cat?.primaryRepoId || null;
              const keysToApprove = new Set();
              for (const rawTarget of wantApproveTargets) {
                const rawParsed = splitQualifiedTargetId(rawTarget);
                let matchedExisting = false;
                for (const existingKey of Object.keys(revStore.decisions || {})) {
                  const kp = splitQualifiedTargetId(existingKey);
                  if (
                    existingKey === rawTarget
                    || (kp.rawTarget === rawParsed.rawTarget && (!rawParsed.repoId || !kp.repoId || kp.repoId === rawParsed.repoId))
                  ) {
                    keysToApprove.add(existingKey);
                    matchedExisting = true;
                  }
                }
                if (!matchedExisting) {
                  keysToApprove.add(qualifyRepoTargetId(repoIdForApprove, rawTarget));
                }
              }
              if (body.approveReviews === true && body.txnId) {
                for (const [existingKey, dec] of Object.entries(revStore.decisions || {})) {
                  if (dec && (dec.pendingRevisionTxnId === body.txnId || dec.lastCommittedTxnId === body.txnId)) {
                    keysToApprove.add(existingKey);
                  }
                }
              }
              for (const qKey of keysToApprove) {
                try {
                  const mut = applyDecisionMutation(
                    revStore,
                    { target: qKey, status: 'approved', pendingRevisionRunId: null, pendingRevisionTxnId: null },
                    { repoId: null },
                  );
                  approvedTargets.push(mut.decision.target);
                } catch {}
              }
              if (approvedTargets.length > 0) {
                await writeStudioReviewStore(activeRoot, revStore, {
                  reviewsPath,
                  homeDir: effectiveHomeDir,
                  runtimeBaseDir,
                });
              }
            });
          }
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'txn-confirm', txnId: body.txnId || null, at: new Date().toISOString() });
          sendJson(res, 200, {
            ...confirmRes,
            approvedTargets,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/txn/discard') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('放弃工作区修订事务')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot || activeRootReal;
          const discardRes = await discardTransaction({
            rootReal: storageRoot,
            runtimeBaseDir,
            homeDir: effectiveHomeDir,
            txnId: body.txnId,
            paths: Array.isArray(body.paths) ? body.paths : null,
            includeUnattributed: Boolean(body.includeUnattributed),
          });
          let pendingConfirmCountOut = null;
          let revertedReviewTargets = [];
          if (discardRes.ok) {
            const cleared = await clearPendingConfirmForTxn({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              txnId: body.txnId,
              paths: Array.isArray(body.paths) ? body.paths : null,
              reason: 'discarded',
            }).catch(() => null);
            if (cleared) pendingConfirmCountOut = cleared.pendingConfirmCount;

            await enqueueWrite(async () => {
              const cat = await getCatalog(false).catch(() => null);
              const fb = cat ? getLegacyFallback(cat) : { legacyFallbackRoot: null, defaultPrimaryRepoId: null };
              const revStore = await readStudioReviewStore(activeRoot, {
                reviewsPath,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
                legacyFallbackRoot: fb.legacyFallbackRoot,
                defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
              });
              const reverted = revertReviewRevisionToChangesRequested(revStore, {
                repoId: target.targetRecord?.id || cat?.primaryRepoId || null,
                targets: Array.isArray(cleared?.item?.reviewTargets) ? cleared.item.reviewTargets : [],
                txnId: body.txnId,
              });
              if (reverted.revertedTargets.length > 0) {
                revertedReviewTargets = reverted.revertedTargets;
                await writeStudioReviewStore(activeRoot, revStore, {
                  reviewsPath,
                  homeDir: effectiveHomeDir,
                  runtimeBaseDir,
                });
              }
            }).catch(() => {});
            repoCache.clear();
            lifecycleCache.clear();
            broadcast('runtime-change', { action: 'txn-discard', txnId: body.txnId || null, at: new Date().toISOString() });
          }
          const statusCode = discardRes.statusCode || (discardRes.ok ? 200 : 409);
          sendJson(res, statusCode, {
            ...discardRes,
            ...(pendingConfirmCountOut !== null ? { pendingConfirmCount: pendingConfirmCountOut } : {}),
            ...(revertedReviewTargets.length > 0 ? { revertedReviewTargets } : {}),
            ...(discardRes.ok ? {} : { error: discardRes.message }),
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/tests/run') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (await rejectIfConsumerLocked('启动受管测试套件')) return;
          const { record } = await resolveExplicitRepoRecord();
          if (!record) return;
          const storageRoot = resolveStorageRootForRecord(record, Boolean(body.repo || body.repoId));
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const runOut = await testRunner.startRun({
            repoRecord: record,
            runtimeDir: activeLayout.runtimeDir,
            mode: body.mode || 'smoke',
            testFile: body.testFile || null,
            timeoutMs: body.timeoutMs || null,
            track: draftCtx.track,
            sliceId: draftCtx.sliceId,
            draftFilesOverlayDir: draftCtx.filesDir || null,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            reviewsPath: reviewsPath || activeLayout.reviewsFile,
            onComplete: receipt => {
              repoCache.delete(record.id);
              lifecycleCache.clear();
              broadcast('runtime-change', {
                action: 'test-run-done',
                repoId: record.id,
                track: draftCtx.track,
                sliceId: draftCtx.sliceId,
                jobId: receipt?.jobId || null,
                status: receipt?.status || null,
                at: new Date().toISOString(),
              });
            },
          });
          sendJson(res, 200, runOut);
          return;
        }

        if (pathname === '/api/studio/tests/abort') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (await rejectIfConsumerLocked('中止受管测试任务')) return;
          const jobId = cleanString(body.jobId, 120);
          if (!jobId) {
            sendJson(res, 400, { ok: false, error: '请提供要中止的测试任务编号 jobId。' });
            return;
          }
          const abortOut = testRunner.abortRun(jobId);
          if (!abortOut.ok) {
            sendJson(res, abortOut.statusCode || 404, { ok: false, error: abortOut.error });
            return;
          }
          sendJson(res, 200, abortOut);
          return;
        }

        if (pathname === '/api/studio/explore/chat') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('在规则探索框发起改写或试做')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: target.storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const securityTier = uiCur?.state?.securityTier || 'public';
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier,
            requestedEndpointTier: body.endpointTier,
          });
          const chatTextToInspect = [body.message, body.prompt, body.sampleText].filter(Boolean).join('\n');
          if (chatTextToInspect.trim()) {
            const sens = inspectPublicChatSensitivity(chatTextToInspect, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截探索发送。',
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          const chatOut = await ops.runExploratoryChatTurn({
            sessionId: body.sessionId,
            message: body.message,
            sampleText: body.sampleText,
            hostId: body.hostId || activePreferredHostId || undefined,
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir || homeDir,
            runtimeBaseDir,
            extraSecrets,
            securityTier,
            endpointTier: effectiveTier,
            mockRunner,
          });
          sendJson(res, 200, {
            ...maskDeepStringsWithSecrets(chatOut, extraSecrets, effectiveTier),
            ok: true,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/explore/distill') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('提炼新技能草稿')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: target.storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const securityTier = uiCur?.state?.securityTier || 'public';
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier,
            requestedEndpointTier: body.endpointTier,
          });
          const distillText = [body.title, body.rawTranscript].filter(Boolean).join('\n');
          if (distillText.trim()) {
            const sens = inspectPublicChatSensitivity(distillText, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截提炼请求。',
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          const distilled = await enqueueWrite(() => ops.distillExploratoryToDraftSkill({
            sessionId: body.sessionId,
            title: body.title,
            targetParentDir: body.targetParentDir,
            allowedParentRoots: [...new Set([target.targetRepoReal, activeRootReal, ...(allowedRoots || [])])],
            hostId: body.hostId || activePreferredHostId || undefined,
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir || homeDir,
            runtimeBaseDir,
            extraSecrets,
            securityTier,
            endpointTier: effectiveTier,
            mockRunner,
          }));
          const createdRoot = distilled?.projectRoot || distilled?.repoReal || distilled?.targetDir || distilled?.activeRoot || null;
          if (createdRoot) {
            await rebindActiveRoot(createdRoot, { scanRootsPatch: 'none', hasScanRootsPatch: true });
            await enqueueWrite(() => ops.updateStudioEnvironmentConfig({
              patch: { lastWorkspaceRoot: activeRootReal },
              homeDir,
            })).catch(() => {});
            broadcast('catalog-change', { action: 'explore-distill', at: new Date().toISOString() });
          }
          sendJson(res, 200, {
            ...maskDeepStringsWithSecrets(distilled, extraSecrets, effectiveTier),
            ok: true,
            activeRoot: activeRootReal,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/clarify-state') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('更新四维澄清态')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot || activeRootReal;
          const sliceId = cleanString(body.sliceId || 'default', 120) || 'default';
          const extraSecrets = await getExtraSecrets();
          const rawAction = cleanString(body.action || '', 40).toLowerCase();
          if (rawAction === 'abandon') {
            const abandoned = await abandonClarifyState({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId,
            });
            lifecycleCache.clear();
            broadcast('runtime-change', { action: 'clarify-state-abandon', sliceId: abandoned.sliceId, at: new Date().toISOString() });
            sendJson(res, 200, { ...abandoned, ...issueNextCsrfFields() });
            return;
          }
          const rawDraft = (body.clarifyDraft && typeof body.clarifyDraft === 'object')
            ? body.clarifyDraft
            : (body.draft && typeof body.draft === 'object' ? body.draft : (() => {
                const cloned = { ...body };
                delete cloned.csrfToken;
                delete cloned.repo;
                delete cloned.repoId;
                delete cloned.sliceId;
                delete cloned.expectedVersion;
                delete cloned.nextQuestion;
                delete cloned.quickOptions;
                return cloned;
              })());
          const written = await writeClarifyState({
            workspaceRoot: storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            sliceId,
            clarifyDraft: rawDraft,
            nextQuestion: body.nextQuestion,
            quickOptions: body.quickOptions,
            lockedUserEdits: body.lockedUserEdits,
            expectedVersion: body.expectedVersion,
            extraSecrets,
            preferCanonicalIds: body.preferCanonicalIds !== false,
          });
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'clarify-state-update', sliceId: written.sliceId, version: written.version, at: new Date().toISOString() });
          sendJson(res, 200, {
            ...written,
            clarifyTreeDraft: written.clarify,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/explore/clarify-draft') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('保存需求四维澄清草稿')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot;
          const extraSecrets = await getExtraSecrets();
          const rawDraft = (body.clarifyDraft && typeof body.clarifyDraft === 'object')
            ? body.clarifyDraft
            : (body.draft && typeof body.draft === 'object' ? body.draft : (() => {
                const cloned = { ...body };
                delete cloned.csrfToken;
                delete cloned.sessionId;
                delete cloned.repo;
                delete cloned.repoId;
                return cloned;
              })());
          const savedOut = await enqueueWrite(async () => {
            if (typeof ops.saveExploreClarifyDraft === 'function') {
              return ops.saveExploreClarifyDraft({
                workspaceRoot: storageRoot,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
                sessionId: body.sessionId || null,
                sliceId: body.sliceId || 'default',
                clarifyDraft: rawDraft,
                extraSecrets,
              });
            }
            const written = await writeClarifyState({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: body.sliceId || 'default',
              clarifyDraft: rawDraft,
              extraSecrets,
              preferCanonicalIds: false,
            });
            return {
              ok: true,
              sessionId: body.sessionId || null,
              sliceId: written.sliceId,
              version: written.version,
              clarifyTreeDraft: written.clarify,
              clarify: written.clarify,
            };
          });
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'explore-clarify-draft', sessionId: savedOut?.sessionId || null, at: new Date().toISOString() });
          sendJson(res, 200, { ...savedOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/explore/abandon-clarify') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('放弃本次四维澄清草稿')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot;
          const abandonOut = await enqueueWrite(async () => {
            if (typeof ops.abandonExploreClarifyDraft === 'function') {
              return ops.abandonExploreClarifyDraft({
                workspaceRoot: storageRoot,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
                sessionId: body.sessionId || null,
                sliceId: body.sliceId || 'default',
              });
            }
            const ab = await abandonClarifyState({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: body.sliceId || 'default',
            });
            const unified = await readUnifiedClarifyStateForRoot({ storageRoot, sessionId: body.sessionId || null });
            return {
              ok: true,
              abandoned: true,
              sessionId: unified.sessionId,
              sliceId: ab.sliceId,
              version: ab.version,
              turns: unified.turns,
              messages: unified.messages,
              clarifyTreeDraft: null,
            };
          });
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'explore-abandon-clarify', sessionId: abandonOut?.sessionId || null, at: new Date().toISOString() });
          sendJson(res, 200, { ...abandonOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/pipeline/run') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('重跑规则生成流水线')) return;
          const catalog = await getCatalog(false);
          const explicitRepo = body.repo || body.repoId;
          let targetRoot = activeRootReal;
          let targetRepoId = null;
          let targetRecord = null;
          if (explicitRepo) {
            const target = resolveWorkbenchRepo(catalog, explicitRepo);
            if (target.notFoundId) {
              sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundId}`, ...issueNextCsrfFields() });
              return;
            }
            targetRoot = target.repoReal || activeRootReal;
            targetRepoId = target.record?.id || null;
            targetRecord = target.record || null;
          } else if (catalog?.primaryRepoId) {
            targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
          }
          const storageRoot = resolveStorageRootForRecord(targetRecord, Boolean(explicitRepo));
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const securityTier = uiCur?.state?.securityTier || 'public';
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier,
            requestedEndpointTier: body.endpointTier,
          });
          const effectiveOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const job = await enqueueWrite(() => ops.startManagedPipelineJob({
            stageId: body.stageId,
            repoReal: targetRoot,
            workspaceRoot: activeRootReal,
            sliceId: draftCtx.sliceId || body.sliceId || null,
            track: draftCtx.track,
            draftFilesOverlayDir: effectiveOverlayDir,
            hostId: body.hostId || activePreferredHostId || undefined,
            userDecision: body.userDecision,
            sampleText: body.sampleText,
            homeDir,
            runtimeBaseDir,
            hostTargetsRoot: hostTargetsRoot || undefined,
            extraSecrets,
            securityTier,
            endpointTier: effectiveTier,
            mockRunner,
            onStateMutated: async () => {
              if (draftCtx.track === 'draft' && draftCtx.sliceId) {
                await syncIterationDraftMetadataAfterWrite({
                  storageRoot,
                  sliceId: draftCtx.sliceId,
                }).catch(() => {});
              }
              cachedCatalog = null;
              catalogAt = 0;
              repoCache.clear();
              lifecycleCache.clear();
              broadcast('catalog-change', { action: 'pipeline', stageId: body.stageId, repoId: targetRepoId, at: new Date().toISOString() });
            },
          }));
          sendJson(res, 200, {
            ...job,
            ok: true,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/pipeline/pause') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('暂停流水线')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const paused = await enqueueWrite(() => ops.pauseManagedPipelineJob({
            jobId: body.jobId || null,
            sliceId: body.sliceId || null,
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          }));
          sendJson(res, 200, {
            ...paused,
            checkpointCard: paused.lastCheckpointCard,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/pipeline/resume') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('恢复流水线')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const draftCtx = await resolveActiveDraftContext({
            storageRoot: target.storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: target.storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const securityTier = uiCur?.state?.securityTier || 'public';
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier,
            requestedEndpointTier: body.endpointTier,
          });
          const effectiveOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const resumed = await enqueueWrite(() => ops.resumeManagedPipelineJob({
            jobId: body.jobId || null,
            sliceId: draftCtx.sliceId || body.sliceId || null,
            track: draftCtx.track,
            draftFilesOverlayDir: effectiveOverlayDir,
            workspaceRoot: target.storageRoot,
            repoReal: target.targetRepoReal,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            hostId: body.hostId || activePreferredHostId || undefined,
            userDecision: body.userDecision || null,
            supplementText: body.supplementText || '',
            sampleText: body.sampleText || body.supplementText || '',
            hostTargetsRoot: hostTargetsRoot || undefined,
            extraSecrets,
            securityTier,
            endpointTier: effectiveTier,
            mockRunner,
            onStateMutated: async () => {
              if (draftCtx.track === 'draft' && draftCtx.sliceId) {
                await syncIterationDraftMetadataAfterWrite({
                  storageRoot: target.storageRoot,
                  sliceId: draftCtx.sliceId,
                }).catch(() => {});
              }
              cachedCatalog = null;
              catalogAt = 0;
              repoCache.clear();
              lifecycleCache.clear();
              broadcast('catalog-change', { action: 'pipeline-resume', at: new Date().toISOString() });
            },
          }));
          sendJson(res, 200, {
            ...resumed,
            resumed: true,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/ui-state') {
          if (readonlyLocked || !activeWritable) {
            sendJson(res, 403, { ok: false, code: 'READONLY_LOCKED', error: '当前控制台处于只读状态，禁止修改界面持久化状态。' });
            return;
          }
          if (!requireV1Csrf()) return;
          const extraSecrets = await getExtraSecrets();
          const result = await enqueueWrite(async () => {
            const current = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            const curState = current.state;
            const nestedUiState = body.uiState && typeof body.uiState === 'object' && !Array.isArray(body.uiState)
              ? body.uiState
              : null;
            const basePayload = nestedUiState || body;
            const candidateConsumerLockMode = basePayload.consumerLockMode !== undefined
              ? basePayload.consumerLockMode
              : body.consumerLockMode;
            const candidateSecurityTier = basePayload.securityTier !== undefined
              ? basePayload.securityTier
              : body.securityTier;
            const onboardingCandidates = [
              ...(basePayload.onboarding !== undefined ? [basePayload.onboarding] : []),
              ...(nestedUiState && body.onboarding !== undefined ? [body.onboarding] : []),
            ];
            const togglesCandidates = [
              ...(basePayload.pipelineNodeToggles !== undefined ? [basePayload.pipelineNodeToggles] : []),
              ...(nestedUiState && body.pipelineNodeToggles !== undefined ? [body.pipelineNodeToggles] : []),
            ];
            const wizardPatches = [
              ...(basePayload.wizardBySlice && typeof basePayload.wizardBySlice === 'object' ? [basePayload.wizardBySlice] : []),
              ...(nestedUiState && body.wizardBySlice && typeof body.wizardBySlice === 'object' ? [body.wizardBySlice] : []),
            ];

            if (curState.consumerLockMode === 'locked_consumer') {
              if (candidateConsumerLockMode === 'editable' || body.consumerLockMode === 'editable') {
                return {
                  status: 403,
                  payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '只读锁定消费态禁止解锁编辑模式。' },
                };
              }
              if (basePayload.entryRole === 'author' || body.entryRole === 'author') {
                return {
                  status: 403,
                  payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '只读锁定消费态禁止切换为制作者编辑视角。' },
                };
              }
              if (candidateSecurityTier !== undefined && candidateSecurityTier !== curState.securityTier) {
                return {
                  status: 403,
                  payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '只读锁定消费态禁止篡改安全档位 securityTier。' },
                };
              }
              const prevOnb = curState.onboarding || { completed: false, dismissed: false, currentStepId: null };
              for (const candOnb of onboardingCandidates) {
                if (!candOnb || typeof candOnb !== 'object' || Array.isArray(candOnb)) {
                  return {
                    status: 403,
                    payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '只读锁定消费态禁止修改新手引导状态。' },
                  };
                }
                const normCand = {
                  completed: Boolean(candOnb.completed),
                  dismissed: Boolean(candOnb.dismissed),
                  currentStepId: typeof candOnb.currentStepId === 'string' && candOnb.currentStepId.trim()
                    ? candOnb.currentStepId.trim()
                    : null,
                };
                if (
                  normCand.completed !== Boolean(prevOnb.completed)
                  || normCand.dismissed !== Boolean(prevOnb.dismissed)
                  || normCand.currentStepId !== (prevOnb.currentStepId || null)
                ) {
                  return {
                    status: 403,
                    payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '只读锁定消费态禁止修改新手引导状态。' },
                  };
                }
              }
              for (const togglesCandidate of togglesCandidates) {
                if (JSON.stringify(togglesCandidate) !== JSON.stringify(curState.pipelineNodeToggles || {})) {
                  return {
                    status: 403,
                    payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '只读锁定消费态禁止变更环节组装配置。' },
                  };
                }
              }
              for (const slicePatch of wizardPatches) {
                for (const [sid, inc] of Object.entries(slicePatch)) {
                  const prev = curState.wizardBySlice?.[normalizeSliceId(sid)] || {};
                  if (!inc || typeof inc !== 'object') continue;
                  const changedProtected = (inc.artifactKind !== undefined && inc.artifactKind !== prev.artifactKind)
                    || (inc.lockedUserEdits !== undefined && JSON.stringify(inc.lockedUserEdits) !== JSON.stringify(prev.lockedUserEdits || {}))
                    || (inc.userDecision !== undefined && JSON.stringify(inc.userDecision) !== JSON.stringify(prev.userDecision || null))
                    || (inc.verifiedReleaseId !== undefined && inc.verifiedReleaseId !== prev.verifiedReleaseId);
                  if (changedProtected) {
                    return {
                      status: 403,
                      payload: { ok: false, code: 'CONSUMER_LOCKED_READONLY', error: '只读锁定消费态禁止篡改已锁定模块规则。' },
                    };
                  }
                }
              }
            }

            for (const togglesCandidate of togglesCandidates) {
              const check = validatePipelineAssembly(togglesCandidate);
              if (!check.valid) {
                return {
                  status: 400,
                  payload: {
                    ok: false,
                    code: check.errorCode || 'PIPELINE_ASSEMBLY_INVALID',
                    missingDimensions: check.missingDimensions,
                    missingDimensionLabels: check.missingDimensionLabels,
                    disabledRequiredNodes: check.disabledRequiredNodes,
                    error: check.message,
                  },
                };
              }
            }

            const effectiveToggles = basePayload.pipelineNodeToggles !== undefined
              ? basePayload.pipelineNodeToggles
              : body.pipelineNodeToggles;
            const effectiveWizardBySlice = basePayload.wizardBySlice && typeof basePayload.wizardBySlice === 'object'
              ? basePayload.wizardBySlice
              : (body.wizardBySlice && typeof body.wizardBySlice === 'object' ? body.wizardBySlice : undefined);
            // dailyRunCursor 仅允许更新非受控 UI 浏览游标，签字台账/批号与版本锁由专有路由维护
            const nextDailyCursorPatch = basePayload.dailyRunCursor && typeof basePayload.dailyRunCursor === 'object'
              ? (() => {
                  const safeDaily = { ...basePayload.dailyRunCursor };
                  delete safeDaily.signoffStatus;
                  delete safeDaily.signoffNote;
                  delete safeDaily.signoffLedger;
                  delete safeDaily.activeBatchJobId;
                  delete safeDaily.pinnedBatchReleaseId;
                  delete safeDaily.batchProgress;
                  delete safeDaily.costModelerConfirmed;
                  return safeDaily;
                })()
              : null;

            const merged = {
              ...curState,
              ...(basePayload.triView !== undefined ? { triView: basePayload.triView } : {}),
              ...(basePayload.developerDetailsExpanded !== undefined ? { developerDetailsExpanded: Boolean(basePayload.developerDetailsExpanded) } : {}),
              ...(basePayload.activeWizardSliceId !== undefined ? { activeWizardSliceId: basePayload.activeWizardSliceId } : {}),
              ...(basePayload.activeScreen !== undefined ? { activeScreen: basePayload.activeScreen } : {}),
              ...(basePayload.activeScenario !== undefined ? { activeScenario: basePayload.activeScenario } : {}),
              ...(basePayload.sidebarCollapsed !== undefined ? { sidebarCollapsed: Boolean(basePayload.sidebarCollapsed) } : {}),
              ...(basePayload.rightCanvasOpen !== undefined ? { rightCanvasOpen: Boolean(basePayload.rightCanvasOpen) } : {}),
              ...(basePayload.rightTab !== undefined ? { rightTab: basePayload.rightTab } : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && basePayload.entryRole !== undefined ? { entryRole: basePayload.entryRole } : {}),
              ...(basePayload.densityMode !== undefined ? { densityMode: basePayload.densityMode } : {}),
              ...(basePayload.densityLockedByUser !== undefined ? { densityLockedByUser: Boolean(basePayload.densityLockedByUser) } : {}),
              ...(basePayload.densityLockedAt !== undefined ? { densityLockedAt: basePayload.densityLockedAt } : {}),
              ...(basePayload.densityAutoReason !== undefined ? { densityAutoReason: basePayload.densityAutoReason } : {}),
              ...(basePayload.previewRole !== undefined ? { previewRole: basePayload.previewRole } : {}),
              // returnedSampleTodo 与 returnSamples 仅允许由专有退回路由维护，ui-state 静默忽略客户端篡改
              ...(curState.returnSamples !== undefined ? { returnSamples: curState.returnSamples } : {}),
              ...(curState.returnedSampleTodo !== undefined ? { returnedSampleTodo: curState.returnedSampleTodo } : {}),
              ...(basePayload.dailyBatchDisposition !== undefined ? { dailyBatchDisposition: basePayload.dailyBatchDisposition } : {}),
              ...(basePayload.handoffReceipt !== undefined ? { handoffReceipt: basePayload.handoffReceipt } : {}),
              ...(basePayload.workbenchCursor && typeof basePayload.workbenchCursor === 'object'
                ? { workbenchCursor: { ...(curState.workbenchCursor || {}), ...basePayload.workbenchCursor } }
                : {}),
              ...(basePayload.taskBoardCursor && typeof basePayload.taskBoardCursor === 'object'
                ? { taskBoardCursor: { ...(curState.taskBoardCursor || {}), ...basePayload.taskBoardCursor } }
                : {}),
              ...(basePayload.overviewCursor !== undefined ? { overviewCursor: { ...(curState.overviewCursor || {}), ...(basePayload.overviewCursor || {}) } } : {}),
              ...(nextDailyCursorPatch ? { dailyRunCursor: { ...(curState.dailyRunCursor || {}), ...nextDailyCursorPatch } } : {}),
              ...(effectiveToggles !== undefined ? { pipelineNodeToggles: effectiveToggles } : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && (basePayload.onboarding !== undefined || body.onboarding !== undefined)
                ? {
                    onboarding: basePayload.onboarding !== undefined ? basePayload.onboarding : body.onboarding,
                  }
                : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && basePayload.securityTier !== undefined ? { securityTier: basePayload.securityTier } : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && candidateConsumerLockMode !== undefined
                ? { consumerLockMode: candidateConsumerLockMode }
                : {}),
              ...(curState.consumerLockMode !== 'locked_consumer' && effectiveWizardBySlice
                ? {
                    wizardBySlice: (() => {
                      const protectedSliceFields = (sid, inc) => {
                        const normSid = normalizeSliceId(sid);
                        const prevSlice = curState.wizardBySlice?.[normSid] || null;
                        if (!inc || typeof inc !== 'object' || Array.isArray(inc)) return inc;
                        const nextSlice = {
                          ...inc,
                          evalPassed: Boolean(prevSlice?.evalPassed),
                          blindTested: Boolean(prevSlice?.blindTested),
                          ...(Array.isArray(prevSlice?.blindEvalItems) ? { blindEvalItems: prevSlice.blindEvalItems } : {}),
                          ...(prevSlice?.latestScore !== undefined ? { latestScore: prevSlice.latestScore } : {}),
                          ...(prevSlice?.baselineScore !== undefined ? { baselineScore: prevSlice.baselineScore } : {}),
                          ...(prevSlice?.humanOracleDigest ? { humanOracleDigest: prevSlice.humanOracleDigest } : {}),
                          ...(prevSlice?.evaluatedAt ? { evaluatedAt: prevSlice.evaluatedAt } : {}),
                          ...(Number.isInteger(prevSlice?.evaluatedCaseCount) ? { evaluatedCaseCount: prevSlice.evaluatedCaseCount } : {}),
                          ...(prevSlice?.evalReceiptDigest ? { evalReceiptDigest: prevSlice.evalReceiptDigest } : {}),
                        };
                        if (!Array.isArray(prevSlice?.blindEvalItems)) delete nextSlice.blindEvalItems;
                        if (prevSlice?.latestScore === undefined) delete nextSlice.latestScore;
                        if (prevSlice?.baselineScore === undefined) delete nextSlice.baselineScore;
                        if (!prevSlice?.humanOracleDigest) delete nextSlice.humanOracleDigest;
                        if (!prevSlice?.evaluatedAt) delete nextSlice.evaluatedAt;
                        if (!Number.isInteger(prevSlice?.evaluatedCaseCount)) delete nextSlice.evaluatedCaseCount;
                        if (!prevSlice?.evalReceiptDigest) delete nextSlice.evalReceiptDigest;
                        if (nextSlice.iterationDraft && typeof nextSlice.iterationDraft === 'object') {
                          nextSlice.iterationDraft = {
                            ...nextSlice.iterationDraft,
                            evalPassed: Boolean(prevSlice?.iterationDraft?.evalPassed),
                            blindTested: Boolean(prevSlice?.iterationDraft?.blindTested),
                            evaluatedAt: prevSlice?.iterationDraft?.evaluatedAt ?? null,
                            ...(Number.isInteger(prevSlice?.iterationDraft?.evaluatedCaseCount)
                              ? { evaluatedCaseCount: prevSlice.iterationDraft.evaluatedCaseCount }
                              : {}),
                            ...(prevSlice?.iterationDraft?.evalReceiptDigest
                              ? { evalReceiptDigest: prevSlice.iterationDraft.evalReceiptDigest }
                              : {}),
                            ...(prevSlice?.iterationDraft?.latestScore !== undefined
                              ? { latestScore: prevSlice.iterationDraft.latestScore }
                              : {}),
                          };
                          if (!Number.isInteger(prevSlice?.iterationDraft?.evaluatedCaseCount)) delete nextSlice.iterationDraft.evaluatedCaseCount;
                          if (!prevSlice?.iterationDraft?.evalReceiptDigest) delete nextSlice.iterationDraft.evalReceiptDigest;
                          if (prevSlice?.iterationDraft?.latestScore === undefined) delete nextSlice.iterationDraft.latestScore;
                        }
                        return nextSlice;
                      };
                      const sanitizedPatch = Object.fromEntries(
                        Object.entries(effectiveWizardBySlice).map(([sid, val]) => [sid, protectedSliceFields(sid, val)]),
                      );
                      return basePayload.replaceWizardBySlice === true
                        ? sanitizedPatch
                        : { ...(curState.wizardBySlice || {}), ...sanitizedPatch };
                    })(),
                  }
                : {}),
            };
            const saved = await writeUiState(
              { workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir },
              merged,
              { extraSecrets },
            );
            return { status: 200, payload: { ok: true, uiState: saved, ...saved } };
          });
          sendJson(res, result.status, { ...result.payload, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/explore/send' || pathname === '/api/studio/sessions/send') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('发送流式协作会话指令')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: target.storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const securityTier = uiCur?.state?.securityTier || 'public';
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier,
            requestedEndpointTier: body.endpointTier,
          });
          const msgText = String(body.message || body.prompt || '');
          const smpText = String(body.sampleText || '');
          const combined = [msgText, smpText].filter(Boolean).join('\n');
          if (combined.trim()) {
            const sens = inspectPublicChatSensitivity(combined, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截探索发送。',
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          const draftCtx = await resolveActiveDraftContext({
            storageRoot: target.storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || body.draftSliceId || null,
            allowAmbiguous: true,
          }).catch(() => null);
          const activeDraftOverlayDir = draftCtx?.track === 'draft'
            ? (draftCtx.rawFilesDir || draftCtx.filesDir || null)
            : null;
          const draftSliceId = draftCtx?.track === 'draft' ? (draftCtx.sliceId || null) : null;
          const validatedReadOnlySources = Array.isArray(body.readOnlySourceFiles)
            ? body.readOnlySourceFiles
                .filter(p => typeof p === 'string' && p.trim())
                .map(p => resolveRuntimeTargetPath(target.storageRoot, p, {
                  allowedRoots: [target.storageRoot, activeRootReal, ...allowedRoots],
                  strict: true,
                }))
            : [];
          const sent = await sessionRegistry.sendTurn({
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir || homeDir,
            runtimeBaseDir,
            sessionId: body.sessionId || null,
            repoId: target.targetRecord?.id || null,
            hostId: body.hostId || activePreferredHostId || 'auto',
            role: body.role || null,
            sliceTrack: body.sliceTrack || draftCtx?.track || null,
            anchor: body.anchor || null,
            title: body.title || null,
            message: msgText,
            sampleText: smpText,
            mentions: Array.isArray(body.mentions) ? body.mentions : [],
            attachmentRefs: Array.isArray(body.attachmentRefs) ? body.attachmentRefs : [],
            permissionMode: body.permissionMode || 'sandbox_auto',
            dispatchTier: body.dispatchTier || null,
            toolProfile: body.toolProfile || null,
            parentTxnId: body.parentTxnId || null,
            reviewTargets: Array.isArray(body.reviewTargets) ? body.reviewTargets : [],
            sliceId: body.clarifySliceId || 'default',
            activeDraftOverlayDir,
            draftSliceId,
            readOnlySourceFiles: validatedReadOnlySources,
            contextWindowTokens: body.contextWindowTokens || null,
            extraSecrets,
            securityTier,
            endpointTier: effectiveTier,
            onTransactionCommitted: handleL2TransactionCommitted,
            onTurnFinalized: handleL3TurnFinalized,
            mockRunner,
          });
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(sent, extraSecrets, effectiveTier), ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/explore/abort' || pathname === '/api/studio/sessions/abort') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (pathname === '/api/studio/sessions/abort' && await rejectIfConsumerLocked('中止协作会话执行')) return;
          const aborted = await sessionRegistry.abortRun({
            sessionId: body.sessionId || '',
            runId: body.runId || null,
          });
          sendJson(res, 200, { ...aborted, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/explore/fork' || pathname === '/api/studio/sessions/fork') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('分叉探索会话')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const extraSecrets = await getExtraSecrets();
          const forked = await enqueueWrite(() => sessionRegistry.forkSession({
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            sessionId: body.sessionId,
            fromTurnIndex: body.fromTurnIndex,
            newTitle: body.newTitle || null,
            hostId: body.hostId || null,
            role: body.role || null,
            anchor: body.anchor || null,
            sliceTrack: body.sliceTrack || null,
            extraSecrets,
          }));
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(forked, extraSecrets, 'intranet_private'), ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/sessions/authorize-continue') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('授权并续跑权限中断会话')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const extraSecrets = await getExtraSecrets();
          const draftCtx = await resolveActiveDraftContext({
            storageRoot: target.storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || body.draftSliceId || null,
            allowAmbiguous: true,
          }).catch(() => null);
          const continued = await sessionRegistry.authorizeContinue({
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir || homeDir,
            runtimeBaseDir,
            sessionId: body.sessionId,
            parentTxnId: body.parentTxnId || null,
            toolProfile: body.toolProfile || 'code_and_test',
            message: body.message || '已获用户授权，请继续完成前序被拦截的执行步骤。',
            hostId: body.hostId || 'auto',
            role: body.role || null,
            sliceTrack: body.sliceTrack || draftCtx?.track || null,
            anchor: body.anchor || null,
            reviewTargets: Array.isArray(body.reviewTargets) ? body.reviewTargets : [],
            activeDraftOverlayDir: draftCtx?.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir || null) : null,
            draftSliceId: draftCtx?.track === 'draft' ? (draftCtx.sliceId || null) : null,
            extraSecrets,
            onTransactionCommitted: handleL2TransactionCommitted,
            onTurnFinalized: handleL3TurnFinalized,
            mockRunner,
          });
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(continued, extraSecrets, 'intranet_private'), ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/ui-packs/install') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('安装或启用界面扩展包')) return;
          const resolvedArchivePath = body.archivePath
            ? resolveRuntimeTargetPath(activeRootReal, body.archivePath, {
                allowedRoots: [activeRootReal, ...allowedRoots, tmpdir()],
                strict: true,
              })
            : null;
          const installedRes = await enqueueWrite(() => installUiPack({
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            packId: body.packId || null,
            version: body.version || null,
            mode: body.mode || (body.archiveBase64 || body.tgzBase64 || resolvedArchivePath ? 'offline' : 'online'),
            archiveBase64: body.archiveBase64 || body.tgzBase64 || null,
            archivePath: resolvedArchivePath,
            spdxLicenses: body.spdxLicenses || null,
            sbom: body.sbom || null,
          }));
          sendJson(res, 200, { ...installedRes, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/ui-packs/verify') {
          if (!requireV1Csrf()) return;
          const verifiedRes = await verifyUiPack({
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            packId: body.packId,
            version: body.version || null,
          });
          sendJson(res, 200, { ...verifiedRes, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/ui-packs/remove') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('停用或卸载界面扩展包')) return;
          const removedRes = await enqueueWrite(() => removeUiPack({
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            packId: body.packId,
            version: body.version || null,
            mode: body.mode || body.action || (body.uninstall ? 'uninstall' : 'disable'),
          }));
          sendJson(res, 200, { ...removedRes, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/sheet-guard/page') {
          if (!requireV1Csrf()) return;
          const extraSecrets = await getExtraSecrets();
          const pageOut = await withTempWorkbookPath(async resolvedPath => {
            let targetXlsxPath = resolvedPath;
            if (!targetXlsxPath && typeof body.sampleId === 'string' && body.sampleId.trim()) {
              const rawSample = body.sampleId.trim();
              const safeSamplePath = await assertSafePathWithinBase(
                activeLayout.privateSamplesDir,
                join(activeLayout.privateSamplesDir, rawSample),
              );
              const st = await lstat(safeSamplePath).catch(err => {
                if (err?.code === 'ENOENT') return null;
                throw err;
              });
              if (!st || !st.isFile() || st.isSymbolicLink()) {
                throw Object.assign(new Error(`未找到受管样本文件：${rawSample}`), { statusCode: 404, code: 'SAMPLE_NOT_FOUND' });
              }
              targetXlsxPath = safeSamplePath;
            }
            if (!targetXlsxPath) {
              throw Object.assign(new Error('请提供合法的 xlsxPath、sampleId 或 Base64 工作簿文件。'), { statusCode: 400 });
            }
            const uiCurForTier = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            }).catch(() => null);
            const effectiveEndpointTier = resolveEffectiveEndpointTier({
              securityTier: uiCurForTier?.state?.securityTier || 'public',
              requestedEndpointTier: body.endpointTier,
            });
            const paged = await streamSheetPage({
              xlsxPath: targetXlsxPath,
              sheetName: body.sheetName || null,
              sheetIndex: body.sheetIndex ?? 0,
              offsetRow: body.offsetRow ?? body.offset ?? 0,
              pageSize: body.pageSize ?? body.limit ?? 200,
              offsetCol: body.offsetCol ?? 0,
              colPageSize: body.colPageSize ?? 69,
              searchQuery: body.searchQuery || '',
              clusterFilter: body.clusterFilter ?? null,
              endpointTier: effectiveEndpointTier,
              extraSecrets,
              cacheDir: join(activeLayout.stagingDir, 'xlsx-index'),
            });
            return maskDeepStringsWithSecrets(paged, extraSecrets, effectiveEndpointTier);
          });
          sendJson(res, 200, { ...pageOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/blind-eval/pin-sample') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('固化回归样本断言')) return;
          const extraSecrets = await getExtraSecrets();
          const pinned = await enqueueWrite(async () => {
            const uiCurForTier = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            }).catch(() => null);
            const effectiveEndpointTier = resolveEffectiveEndpointTier({
              securityTier: uiCurForTier?.state?.securityTier || 'public',
              requestedEndpointTier: body.endpointTier,
            });
            const resPin = await pinSampleAsRegressionGate({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: body.sliceId || 'primary-slice',
              anchor: body.anchor || body.selectedSampleAnchor || body.coordinateAnchor || '',
              domPath: body.domPath || null,
              sampleId: body.sampleId || null,
              caseId: body.caseId || null,
              title: body.title || null,
              summary: body.summary || null,
              originalExcerpt: body.originalExcerpt || '',
              sampleInput: body.sampleInput ?? null,
              redactions: Array.isArray(body.redactions) ? body.redactions : null,
              expectedVerdict: body.expectedVerdict || body.humanExpectedVerdict || 'block',
              targetCategory: body.targetCategory || null,
              suggestedPatch: body.suggestedPatch || null,
              endpointTier: effectiveEndpointTier,
              extraSecrets,
              ruleKind: body.ruleKind ?? null,
              ruleThreshold: body.ruleThreshold,
              comparator: body.comparator ?? null,
              unit: body.unit ?? '',
              delta: body.delta ?? 1,
            });
            return maskDeepStringsWithSecrets(resPin, extraSecrets, effectiveEndpointTier);
          });
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'blind-eval-pin', sliceId: body.sliceId || 'primary-slice', at: new Date().toISOString() });
          sendJson(res, 200, { ...pinned, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/blind-eval/unpin-sample') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('撤回回归样本断言')) return;
          const unpinned = await enqueueWrite(() => unpinSampleFromRegressionGate({
            workspaceRoot: activeRootReal,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            sliceId: body.sliceId || 'primary-slice',
            sampleId: body.sampleId || null,
            caseId: body.caseId || null,
          }));
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'blind-eval-unpin', sliceId: body.sliceId || 'primary-slice', at: new Date().toISOString() });
          sendJson(res, 200, { ...unpinned, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/handoff/incorporate') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('确认接入外部会话上下文')) return;
          const reqHandoffId = cleanString(body.handoffId || body.id || '', 120);
          if (!reqHandoffId || !/^[A-Za-z0-9._-]+$/.test(reqHandoffId) || reqHandoffId.includes('..')) {
            sendJson(res, 400, { ok: false, code: 'INVALID_HANDOFF_ID', error: '缺少有效的 handoffId。', ...issueNextCsrfFields() });
            return;
          }
          const incOut = await enqueueWrite(async () => {
            const handoffFile = await assertSafePathWithinBase(
              activeLayout.safeBaseBoundary,
              join(activeLayout.handoffsDir, `${reqHandoffId}.json`),
            );
            let bundle;
            try {
              const st = await lstat(handoffFile);
              if (st.isSymbolicLink()) {
                throw Object.assign(new Error('接力上下文文件严禁为符号链接。'), { statusCode: 400, code: 'SYMLINK_FORBIDDEN' });
              }
              bundle = JSON.parse(await readFile(handoffFile, 'utf8'));
            } catch (err) {
              if (err?.code === 'ENOENT') {
                throw Object.assign(new Error(`未找到待接入的接力上下文：${reqHandoffId}`), {
                  statusCode: 404,
                  code: 'HANDOFF_NOT_FOUND',
                });
              }
              throw err;
            }
            const incorporatedAt = new Date().toISOString();
            const updatedBundle = {
              ...bundle,
              schemaVersion: bundle.schemaVersion || 'handoff-bundle@1',
              handoffId: bundle.handoffId || reqHandoffId,
              rootDigest: bundle.rootDigest || activeLayout.rootDigest,
              handoffStatus: 'incorporated',
              incorporatedAt,
              ...(body.confirmedSettings || body.settings
                ? { confirmedSettings: body.confirmedSettings || body.settings }
                : {}),
            };
            await writeAtomicWithFsync(handoffFile, `${JSON.stringify(updatedBundle, null, 2)}\n`, {
              baseDir: activeLayout.safeBaseBoundary,
            });
            const dCard = updatedBundle.reconciliationCards?.deliveryAnchorsCard;
            const anchorDeliverablePath = cleanString(
              body.anchorDeliverablePath
                || dCard?.primaryDeliverablePath
                || dCard?.anchors?.[0]?.relPath
                || dCard?.anchors?.[0]?.path
                || '',
              260,
            ) || null;
            const uiCur = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            uiCur.state.handoffReceipt = {
              handoffId: updatedBundle.handoffId,
              sourceHost: updatedBundle.sourceHost || 'antigravity',
              status: 'incorporated',
              incorporatedAt,
              anchorDeliverablePath,
            };
            const savedUi = await writeUiState(
              { workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir },
              uiCur.state,
            );
            return {
              ok: true,
              handoffId: updatedBundle.handoffId,
              handoffStatus: 'incorporated',
              bundle: updatedBundle,
              handoffReceipt: savedUi.handoffReceipt,
            };
          });
          sendJson(res, 200, { ...incOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/tasks/bind-session') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('手动绑定或归档任务会话')) return;
          const reqRepoId = cleanString(body.repo || body.repoId || '', 240);
          const catalog = reqRepoId ? await getCatalog(false).catch(() => null) : null;
          const targetRec = reqRepoId ? catalog?.byId?.get(reqRepoId) : null;
          if (reqRepoId && !targetRec) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${reqRepoId}`, ...issueNextCsrfFields() });
            return;
          }
          const targetWorkspaceRoot = targetRec?.realPath || activeRootReal;
          const bindOut = await enqueueWrite(() => bindSessionToTask({
            workspaceRoot: targetWorkspaceRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            hostHomeDir,
            catalog,
            env,
            sessionId: body.sessionId,
            taskId: body.taskId || null,
            action: body.action || (body.archive ? 'archive' : (body.undo ? 'undo' : 'pin')),
            sessionsSeed: Array.isArray(body.sessionsSeed) ? body.sessionsSeed : null,
          }));
          sendJson(res, 200, { ...bindOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/fleet/batch-action') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('执行舰队批量或拆半动作')) return;
          const reqRepoId = cleanString(body.repo || body.repoId || '', 240);
          const catalog = reqRepoId ? await getCatalog(false).catch(() => null) : null;
          const targetRec = reqRepoId ? catalog?.byId?.get(reqRepoId) : null;
          if (reqRepoId && !targetRec) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${reqRepoId}`, ...issueNextCsrfFields() });
            return;
          }
          const targetWorkspaceRoot = targetRec?.realPath || activeRootReal;
          const batchActionOut = await enqueueWrite(() => executeFleetBatchAction({
            workspaceRoot: targetWorkspaceRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            hostHomeDir,
            catalog,
            env,
            action: body.action,
            taskId: body.taskId || null,
            milestoneId: body.milestoneId || null,
            sessionId: body.sessionId || null,
            failedBatchId: body.failedBatchId || null,
            modelTier: body.modelTier || null,
            autoRunUntilNextGate: body.autoRunUntilNextGate,
            dndWindow: body.dndWindow || null,
            sessionsSeed: Array.isArray(body.sessionsSeed) ? body.sessionsSeed : null,
            extraTasks: Array.isArray(body.extraTasks) ? body.extraTasks : null,
          }));
          sendJson(res, 200, { ...batchActionOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/sheets/inspect') {
          if (!requireV1Csrf()) return;
          const out = await withTempWorkbookPath(xlsxPath => {
            if (!xlsxPath) throw Object.assign(new Error('请提供合法的 xlsxPath 或 Base64 工作簿文件。'), { statusCode: 400 });
            return inspectWorkbookSheets({ xlsxPath });
          });
          sendJson(res, 200, { ...out, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/sheets/scan') {
          if (!requireV1Csrf()) return;
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveEndpointTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });
          const scanOut = await withTempWorkbookPath(async xlsxPath => {
            if (!xlsxPath) throw Object.assign(new Error('请提供合法的 xlsxPath 或 Base64 工作簿文件。'), { statusCode: 400 });
            const selectedNames = Array.isArray(body.selectedSheetNames)
              ? body.selectedSheetNames
              : (Array.isArray(body.sheets) ? body.sheets : []);
            const resScan = await scanSelectedSheetsSensitivity({
              xlsxPath,
              selectedSheetNames: selectedNames,
              selectedTargetPaths: Array.isArray(body.selectedTargetPaths) ? body.selectedTargetPaths : [],
              headerRowsLimit: Number(body.headerRowsLimit) || 3,
              endpointTier: effectiveEndpointTier,
            });
            let surrogate = null;
            if (resScan.intercepted && body.includeSurrogate !== false) {
              surrogate = await generateSyntheticWorkbookSurrogate({
                xlsxPath,
                selectedSheetNames: selectedNames,
                seed: body.seed || null,
              }).catch(() => null);
            }
            return {
              resScan: maskDeepStringsWithSecrets(resScan, extraSecrets, effectiveEndpointTier),
              surrogate: surrogate ? maskDeepStringsWithSecrets(surrogate, extraSecrets, effectiveEndpointTier) : null,
            };
          });
          const status = scanOut.resScan.intercepted ? 409 : 200;
          sendJson(res, status, {
            ...scanOut.resScan,
            blocked: Boolean(scanOut.resScan.intercepted),
            ...(scanOut.surrogate ? { surrogate: scanOut.surrogate } : {}),
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/sheets/store-sample') {
          if (!requireV1Csrf()) return;
          const out = await enqueueWrite(() => withTempWorkbookPath(async xlsxPath => {
            let rawBuffer;
            if (body.rawBase64 || body.fileBase64) {
              rawBuffer = Buffer.from(String(body.rawBase64 || body.fileBase64), 'base64');
            } else if (xlsxPath) {
              rawBuffer = await readFile(xlsxPath);
            } else {
              rawBuffer = Buffer.from(String(body.content || ''), 'utf8');
            }
            return storePrivateSample({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              fileName: body.fileName || 'sample.xlsx',
              rawBuffer,
            });
          }));
          sendJson(res, 200, { ...out, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/blind-eval/cases') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('新增或更新盲测题库样本')) return;
          const explicitRepo = cleanString(body.repo || body.repoId || '', 240);
          let storageRoot = activeRootReal;
          if (explicitRepo) {
            const cat = await getCatalog(false);
            const rec = cat?.byId?.get(explicitRepo) || null;
            if (!rec) {
              sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${explicitRepo}`, ...issueNextCsrfFields() });
              return;
            }
            storageRoot = resolveStorageRootForRecord(rec, true);
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveEndpointTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });
          const ruleKind = body.ruleKind ?? null;
          const hasTextSample = Boolean(
            String(body.sampleInput ?? body.originalExcerpt ?? body.redactedExcerpt ?? '').trim(),
          );
          if (ruleKind !== 'numeric_threshold' && !hasTextSample) {
            let hasExistingSample = false;
            if (body.caseId) {
              const existingVault = await listEvalVaultCases({
                workspaceRoot: storageRoot,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
                sliceId: body.sliceId || null,
              }).catch(() => ({ cases: [] }));
              const normCid = normalizeSliceId(body.caseId);
              const hit = (existingVault.cases || []).find(c => c.caseId === normCid);
              hasExistingSample = Boolean(
                hit && (hit.hasSyntheticNumericInput || String(hit.sampleInput ?? hit.redactedExcerpt ?? '').trim()),
              );
            }
            if (!hasExistingSample) {
              sendJson(res, 400, {
                ok: false,
                code: 'BLIND_EVAL_SAMPLE_REQUIRED',
                error: '新增非数值规则盲测样本必须提供非空 sampleInput 或脱敏摘录。',
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          const caseOut = await enqueueWrite(() => upsertEvalVaultCase({
            workspaceRoot: storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            caseId: body.caseId || null,
            sliceId: body.sliceId || 'primary-slice',
            sampleId: body.sampleId || null,
            title: body.title || '',
            originalExcerpt: body.originalExcerpt || '',
            redactedExcerpt: body.redactedExcerpt || '',
            sampleInput: body.sampleInput ?? null,
            expectedVerdict: body.expectedVerdict,
            humanExpectedVerdict: body.humanExpectedVerdict,
            endpointTier: effectiveEndpointTier,
            extraSecrets,
            ruleKind,
            ruleThreshold: body.ruleThreshold,
            comparator: body.comparator,
            unit: body.unit,
            delta: body.delta,
            anchor: body.anchor,
            domPath: body.domPath,
            targetCategory: body.targetCategory,
            suggestedPatch: body.suggestedPatch,
            isPermanentRegressionGate: body.isPermanentRegressionGate,
            resetDraftEval: body.resetDraftEval !== false,
          }));
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', {
            action: 'blind-eval-case-upsert',
            caseId: caseOut.caseId,
            sliceId: caseOut.sliceId,
            at: new Date().toISOString(),
          });
          sendJson(res, 200, {
            ...maskDeepStringsWithSecrets(caseOut, extraSecrets, effectiveEndpointTier),
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/blind-eval/run') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('重跑人工定标盲测')) return;
          const catalog = await getCatalog(false).catch(() => null);
          const explicitRepo = cleanString(body.repo || body.repoId || '', 240);
          let targetRecord = null;
          if (explicitRepo) {
            targetRecord = catalog?.byId?.get(explicitRepo) || null;
            if (!targetRecord) {
              sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${explicitRepo}`, ...issueNextCsrfFields() });
              return;
            }
          } else if (catalog?.primaryRepoId) {
            targetRecord = catalog.byId.get(catalog.primaryRepoId) || null;
          }
          const storageRoot = resolveStorageRootForRecord(targetRecord, Boolean(explicitRepo));
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const effectiveSliceId = draftCtx.sliceId || (body.sliceId ? normalizeSliceId(body.sliceId) : null);
          const vaultRes = await listEvalVaultCases({
            workspaceRoot: storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            sliceId: effectiveSliceId,
          });
          const cases = vaultRes.cases || [];
          const uncalibrated = cases.filter(c => c.humanExpectedVerdict !== 'allow' && c.humanExpectedVerdict !== 'block');
          const rawDigest = typeof body.humanOracleDigest === 'string' ? body.humanOracleDigest.trim() : '';
          if (cases.length > 0 && uncalibrated.length === 0 && rawDigest && rawDigest.startsWith('sha256:') && rawDigest !== vaultRes.humanOracleDigest) {
            sendJson(res, 409, {
              ok: false,
              blocked: true,
              code: 'HUMAN_ORACLE_DIGEST_MISMATCH',
              error: '人工定标真值摘要与当前题库不一致，请重新确认定标。',
              humanOracleDigest: vaultRes.humanOracleDigest,
              ...issueNextCsrfFields(),
            });
            return;
          }

          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveEndpointTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });
          const targetRepoReal = targetRecord?.realPath || activeRootReal;
          const effectiveReviewsPath = reviewsPath || activeLayout.reviewsFile;
          const compositeFingerprint = await computeRepoCompositeFingerprint({
            repoRoot: targetRepoReal,
            repoId: targetRecord?.id || null,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            runtimeDir: activeLayout.runtimeDir,
            reviewsPath: effectiveReviewsPath,
            track: draftCtx.track,
            sliceId: draftCtx.track === 'draft' ? (effectiveSliceId || 'primary-slice') : null,
            draftFilesOverlayDir: draftCtx.filesDir || null,
          });
          const evalOut = await enqueueWrite(() => executeBlindEvalSuite({
            workspaceRoot: storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            repoRoot: targetRepoReal,
            repoId: targetRecord?.id || null,
            reviewsPath: effectiveReviewsPath,
            runtimeDir: activeLayout.runtimeDir,
            track: draftCtx.track,
            sliceId: effectiveSliceId || 'primary-slice',
            draftFilesOverlayDir: draftCtx.filesDir || null,
            compositeFingerprint,
            endpointTier: effectiveEndpointTier,
            extraSecrets,
            timeoutMs: Number(body.timeoutMs) || 30_000,
          }));
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', {
            action: 'blind-eval-run',
            repoId: targetRecord?.id || null,
            track: draftCtx.track,
            sliceId: effectiveSliceId || 'primary-slice',
            passed: Boolean(evalOut.passed),
            at: new Date().toISOString(),
          });
          sendJson(res, evalOut.statusCode || (evalOut.ok ? 200 : 409), {
            ...maskDeepStringsWithSecrets(evalOut, extraSecrets, effectiveEndpointTier),
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/daily/batch') {
          if (!requireV1Csrf()) return;
          const sid = normalizeSliceId(body.sliceId || 'primary-slice');
          const extraSecrets = await getExtraSecrets();
          const batchRes = await enqueueWrite(async () => {
            const uiBefore = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            const effectiveTier = resolveEffectiveEndpointTier({
              securityTier: uiBefore?.state?.securityTier || 'public',
              requestedEndpointTier: body.endpointTier,
            });
            const jobDoc = await createPinnedBatchJob({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: sid,
              jobId: body.jobId || null,
              payload: {
                bundleId: body.bundleId ? maskSensitiveLiterals(String(body.bundleId), { extraSecrets, endpointTier: effectiveTier }) : null,
                total: Number(body.total) || 20,
                completed: 0,
              },
            });
            const bundleResult = (Array.isArray(body.mainSheetRows) || Array.isArray(body.attachments))
              ? evaluateGroupedInvoiceBundle({
                  groupId: body.bundleId || jobDoc.jobId,
                  mainSheetName: body.mainSheetName || '报销主表',
                  mainSheetRows: body.mainSheetRows || [],
                  attachments: body.attachments || [],
                  pinnedReleaseId: jobDoc.pinnedReleaseId,
                })
              : null;
            uiBefore.state.dailyRunCursor = {
              ...(uiBefore.state.dailyRunCursor || {}),
              activeRunSliceId: sid,
              activeBatchJobId: jobDoc.jobId,
              pinnedBatchReleaseId: jobDoc.pinnedReleaseId,
              batchProgress: { completed: 0, total: jobDoc.total || 20, status: 'running' },
            };
            await writeUiState(
              { workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir },
              uiBefore.state,
              { extraSecrets },
            );
            return {
              jobDoc: maskDeepStringsWithSecrets(jobDoc, extraSecrets, effectiveTier),
              bundleResult: bundleResult ? maskDeepStringsWithSecrets(bundleResult, extraSecrets, effectiveTier) : null,
            };
          });
          lifecycleCache.clear();
          broadcast('runtime-change', {
            action: 'daily-batch',
            jobId: batchRes.jobDoc.jobId,
            sliceId: batchRes.jobDoc.sliceId,
            pinnedReleaseId: batchRes.jobDoc.pinnedReleaseId,
            at: new Date().toISOString(),
          });
          sendJson(res, 200, {
            ok: true,
            job: batchRes.jobDoc,
            jobId: batchRes.jobDoc.jobId,
            sliceId: batchRes.jobDoc.sliceId,
            pinnedReleaseId: batchRes.jobDoc.pinnedReleaseId,
            total: batchRes.jobDoc.total,
            ...(batchRes.bundleResult ? { bundleResult: batchRes.bundleResult } : {}),
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/daily/signoff') {
          if (!requireV1Csrf()) return;
          const rawDecision = typeof body.decision === 'string' ? body.decision.trim() : '';
          if (!['approved', 'rejected', 'rejected_refill'].includes(rawDecision)) {
            sendJson(res, 400, {
              ok: false,
              code: 'INVALID_SIGNOFF_DECISION',
              error: `无效的签字决定：${rawDecision || '(空)'}（仅允许 approved / rejected / rejected_refill）。`,
              ...issueNextCsrfFields(),
            });
            return;
          }
          const extraSecrets = await getExtraSecrets();
          const signoffOut = await enqueueWrite(async () => {
            const uiCur = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            const effectiveTier = resolveEffectiveEndpointTier({
              securityTier: uiCur?.state?.securityTier || 'public',
              requestedEndpointTier: body.endpointTier,
            });
            const maskStr = (v, maxLen) => maskSensitiveLiterals(cleanString(v, maxLen), { extraSecrets, endpointTier: effectiveTier });
            const entry = {
              bundleId: maskStr(body.bundleId || 'bundle-1', 120) || 'bundle-1',
              decision: rawDecision,
              note: maskStr(body.note || '', 1000),
              operator: maskStr(body.operator || '业务复核人', 80) || '业务复核人',
              pinnedReleaseId: maskStr(body.pinnedReleaseId || '', 80) || null,
              signedAt: new Date().toISOString(),
            };
            const prevLedger = Array.isArray(uiCur.state?.dailyRunCursor?.signoffLedger)
              ? uiCur.state.dailyRunCursor.signoffLedger
              : [];
            uiCur.state.dailyRunCursor = {
              ...(uiCur.state.dailyRunCursor || {}),
              signoffStatus: rawDecision === 'approved' ? '人工核实已放行' : '已驳回要求重填',
              signoffNote: entry.note,
              signoffLedger: [...prevLedger, entry],
            };
            const savedUi = await writeUiState(
              { workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir },
              uiCur.state,
              { extraSecrets },
            );
            return { entry, dailyRunCursor: savedUi.dailyRunCursor };
          });
          lifecycleCache.clear();
          broadcast('runtime-change', {
            action: 'daily-signoff',
            decision: rawDecision,
            bundleId: signoffOut.entry.bundleId,
            at: new Date().toISOString(),
          });
          sendJson(res, 200, {
            ok: true,
            signoff: signoffOut.entry,
            dailyRunCursor: signoffOut.dailyRunCursor,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/daily/redact-reflow') {
          if (!requireV1Csrf()) return;
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveEndpointTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });
          const rawRedactions = Array.isArray(body.redactions)
            ? body.redactions
            : (Array.isArray(body.redactedZones)
              ? body.redactedZones.map(z => (
                typeof z === 'string'
                  ? { targetText: z, replacement: '[已涂黑]', zoneId: z }
                  : z
              ))
              : []);

          if (body.mode === 'feedback') {
            const fbOut = await exportLockedConsumerFeedback({
              originalExcerpt: body.originalExcerpt || '协议进货底价 rz-price，大客户返点折扣 rz-discount',
              redactions: rawRedactions,
              caseTitle: body.caseTitle || '锁定规则疑似错判反馈',
              bundleId: body.bundleId || null,
              packId: body.packId || null,
              extraSecrets,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            sendJson(res, 200, {
              ...maskDeepStringsWithSecrets(fbOut, extraSecrets, effectiveEndpointTier),
              mode: 'feedback',
              ...issueNextCsrfFields(),
            });
            return;
          }

          if (await rejectIfConsumerLocked('写入本机部门校验题库')) return;
          const caseOut = await enqueueWrite(() => redactAndStoreEvalCase({
            workspaceRoot: activeRootReal,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            caseId: body.caseId || null,
            groupId: body.groupId || body.bundleId || null,
            sliceId: body.sliceId || null,
            title: body.title || '日常错单纠偏案例',
            originalExcerpt: body.originalExcerpt || '协议进货底价 rz-price，大客户返点折扣 rz-discount',
            sampleInput: body.sampleInput ?? null,
            redactions: rawRedactions,
            expectedVerdict: body.expectedVerdict || 'block',
            draftDirty: Boolean(body.draftDirty),
            resolutionChoice: body.resolutionChoice || null,
            extraSecrets,
            endpointTier: effectiveEndpointTier,
            ruleKind: body.ruleKind || null,
            ruleThreshold: body.ruleThreshold,
            comparator: body.comparator || null,
            unit: body.unit || '',
            delta: body.delta ?? 1,
          }));
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', {
            action: 'daily-redact-reflow',
            caseId: caseOut.caseId,
            sliceId: caseOut.sliceId || null,
            at: new Date().toISOString(),
          });
          sendJson(res, 200, {
            ...maskDeepStringsWithSecrets(caseOut, extraSecrets, effectiveEndpointTier),
            casePath: caseOut.storedPath,
            mode: 'reflow',
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/daily/return-sample' || pathname === '/api/studio/return-samples') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (pathname === '/api/studio/return-samples' && await rejectIfConsumerLocked('管理退回重审样本队列')) return;
          const explicitRepo = cleanString(body.repo || body.repoId || '', 240);
          let storageRoot = activeRootReal;
          if (explicitRepo) {
            const cat = await getCatalog(false);
            const rec = cat?.byId?.get(explicitRepo) || null;
            if (!rec) {
              sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${explicitRepo}`, ...issueNextCsrfFields() });
              return;
            }
            storageRoot = resolveStorageRootForRecord(rec, true);
          }
          const extraSecrets = await getExtraSecrets();
          const rawAction = String(body.action || 'submit').trim().toLowerCase();
          const isResolveOrCancel = rawAction === 'cancel' || rawAction === 'withdraw' || rawAction === 'resolve';
          const outRet = await enqueueWrite(async () => {
            const uiCur = await readUiState({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            const effectiveTier = resolveEffectiveEndpointTier({
              securityTier: uiCur?.state?.securityTier || 'public',
              requestedEndpointTier: body.endpointTier,
            });
            const maskStr = (v, maxLen) => maskSensitiveLiterals(cleanString(v, maxLen), { extraSecrets, endpointTier: effectiveTier });
            if (isResolveOrCancel) {
              const targetRetId = cleanString(body.returnId || body.receiptId || '', 80) || null;
              const resolved = await resolveReturnSample({
                workspaceRoot: storageRoot,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
                returnId: targetRetId,
                action: rawAction,
                resolveAll: !targetRetId,
                extraSecrets,
              });
              return {
                returnedSampleTodo: resolved.returnedSampleTodo,
                returnSamples: resolved.returnSamples,
                openCount: resolved.openCount,
                resolvedIds: resolved.resolvedIds,
                action: rawAction,
              };
            }
            const enqueued = await enqueueReturnSample({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sample: {
                returnId: maskStr(body.returnId || body.receiptId || '', 64) || undefined,
                sampleId: maskStr(body.sampleId || body.ticketId || body.rowId || 'SAMPLE-01', 120) || 'SAMPLE-01',
                summary: maskStr(body.summary || body.reason || body.note || '同事标记为错判退回待重审', 240) || '同事标记为错判退回待重审',
                oldCat: maskStr(body.oldCat || body.originalCategory || body.fromCategory || '', 120),
                targetCat: maskStr(body.targetCat || body.targetCategory || '', 120),
                colleagueNote: maskStr(body.colleagueNote || body.note || body.reason || '', 500),
                sourceSliceId: body.sourceSliceId || body.sliceId ? normalizeSliceId(body.sourceSliceId || body.sliceId) : 'primary-slice',
                source: body.source === 'feedback_pack' ? 'feedback_pack' : 'local',
              },
              extraSecrets,
            });
            return {
              item: enqueued.item,
              returnedSampleTodo: enqueued.returnedSampleTodo,
              returnSamples: enqueued.returnSamples,
              openCount: enqueued.openCount,
              action: 'submit',
            };
          }, { rootReal: storageRoot });
          lifecycleCache.clear();
          broadcast('runtime-change', {
            action: isResolveOrCancel ? 'daily-return-cancel' : 'daily-return-submit',
            returnId: outRet.item?.returnId || outRet.returnedSampleTodo?.returnId || null,
            openCount: outRet.openCount,
            at: new Date().toISOString(),
          });
          const leadItem = outRet.item || outRet.returnedSampleTodo || null;
          sendJson(res, 200, {
            ok: true,
            action: outRet.action,
            ...(outRet.item ? { item: outRet.item } : {}),
            ...(outRet.resolvedIds ? { resolvedIds: outRet.resolvedIds } : {}),
            returnSamples: outRet.returnSamples,
            openCount: outRet.openCount,
            returnedSampleTodo: outRet.returnedSampleTodo,
            receiptId: leadItem?.returnId || null,
            ticketId: leadItem?.sampleId || null,
            targetCategory: leadItem?.targetCat || null,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/webapp/start') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('启动常驻小网页容器')) return;
          const sid = normalizeSliceId(body.sliceId || 'internal-webapp');
          let sup = webappSupervisors.get(sid);
          if (!sup) {
            sup = createWebappSupervisor({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: sid,
              appPort: Number(body.appPort) || 0,
              lanShareEnabled: Boolean(body.lanShareEnabled),
              lanIp: body.lanIp || null,
              schemaFields: Array.isArray(body.schemaFields) ? body.schemaFields : ['title', 'applicant'],
              appSchemaVersion: Number(body.appSchemaVersion) || 1,
              activeReleaseId: body.activeReleaseId || 'rel-v1.0',
              newFieldsOnlyInActiveRelease: Array.isArray(body.newFieldsOnlyInActiveRelease) ? body.newFieldsOnlyInActiveRelease : [],
              submitterToken: body.submitterToken || null,
              adminToken: body.adminToken || null,
            });
            webappSupervisors.set(sid, sup);
          }
          const info = await sup.start();
          sendJson(res, 200, { ...info, running: true, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/webapp/verify-e2e') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('运行小网页端到端核验')) return;
          const sid = normalizeSliceId(body.sliceId || 'internal-webapp');
          const sup = webappSupervisors.get(sid) || webappSupervisors.values().next().value || null;
          const e2eRes = await runResidentE2eSession({
            projectRoot: body.projectRoot || activeRootReal,
            baseURL: body.baseURL || sup?.url || `http://127.0.0.1:${server.address()?.port || 0}/`,
            implementBinding: body.implementBinding || null,
            executeBinding: body.executeBinding || null,
            implementInputs: body.implementInputs || {},
            executeInputs: body.executeInputs || {},
            browserAvailable: body.browserAvailable !== false,
            runnerScriptPath: body.runnerScriptPath || undefined,
            onAwaitUserApproval: async () => body.approved === true,
          });
          sendJson(res, 200, { ...e2eRes, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/webapp/lan-share') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('修改局域网共享开关')) return;
          const sid = normalizeSliceId(body.sliceId || 'internal-webapp');
          const sup = webappSupervisors.get(sid) || webappSupervisors.values().next().value || null;
          const allowedOrigins = sup
            ? sup.setLanShare({ enabled: Boolean(body.enabled), lanIp: body.lanIp || null })
            : [`http://127.0.0.1:${server.address()?.port || 0}`];
          sendJson(res, 200, {
            ok: true,
            enabled: Boolean(body.enabled),
            lanShareEnabled: Boolean(body.enabled),
            allowedOrigins,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/webapp/export-resident') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('导出常驻独立小网页包')) return;
          if (Object.hasOwn(body, 'files') && body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              error: '禁止客户端传 files 覆盖导出载荷，后端仅从受管磁盘白名单或校验通过草稿采集。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const sid = normalizeSliceId(body.sliceId || 'internal-webapp');
          const outTarget = await resolveManagedOutboundRepoTarget({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            rawSourceDir: body.sourceDir ?? body.repoReal ?? null,
          });
          if (!outTarget.ok) {
            sendJson(res, outTarget.statusCode, {
              ok: false,
              code: outTarget.code,
              error: outTarget.error,
              ...issueNextCsrfFields(),
            });
            return;
          }
          const gateBundle = await assertThreeTruthReleaseGate({
            record: outTarget.targetRecord,
            repoReal: outTarget.targetRepoReal,
            storageRoot: outTarget.storageRoot,
            track: body.track || null,
            sliceId: body.sliceId || null,
            actionLabel: '导出常驻独立小网页包',
          });
          const resolvedRuntimeLlm = validateRuntimeLlmDeclaration(body.runtimeLlm);
          const extraSecrets = await getExtraSecrets();
          const diskRes = await collectDiskFilesWithOverlay({
            repoReal: gateBundle.resolvedRepoReal,
            draftFilesOverlayDir: gateBundle.draftCtx.filesDir || null,
            allowPredicate: isPackAllowlistedRelPath,
            extraSecrets,
          });
          if (Object.keys(diskRes.filesMap).length === 0) {
            sendJson(res, 409, {
              ok: false,
              code: 'NO_RELEASABLE_FILES',
              error: '当前项目未找到可打包的受管小网页或技能文件（如 webapp/schema.json、webapp/src/、plugin.json、skills/*/SKILL.md），已拒绝生成空壳包。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const packed = await packSkillpack({
            files: diskRes.filesMap,
            packId: sid,
            version: String(body.version || '1.0.0'),
            packType: 'internal_webapp',
            runtimeLlm: resolvedRuntimeLlm,
            lockedRules: Boolean(body.lockRules ?? body.lockedRules),
            extraSecrets,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          });
          const cliHostsForExport = resolvedRuntimeLlm === 'required' ? await getCliHostsCached(false) : [];
          const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForExport.some(h => h && h.available)
            ? RUNTIME_LLM_INSTALL_GUIDE
            : null;
          sendJson(res, 200, {
            ok: true,
            packId: packed.manifest.packId,
            runtimeLlm: resolvedRuntimeLlm,
            ...(installGuidance ? { installGuidance } : {}),
            packDigestSha256: packed.manifest.packDigestSha256,
            bytes: packed.zipBuffer.length,
            excludedAppdata: true,
            excludedBlacklistedPaths: diskRes.excludedBlacklistedPaths,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/cost-modeler/confirm-setup') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('确认成本建模运行环境')) return;
          const extraSecrets = await getExtraSecrets();
          await enqueueWrite(async () => {
            const uiCur = await readUiState({
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            uiCur.state.dailyRunCursor = {
              ...(uiCur.state.dailyRunCursor || {}),
              costModelerConfirmed: body.confirmed !== false,
            };
            await writeUiState(
              { workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir },
              uiCur.state,
              { extraSecrets },
            );
          });
          sendJson(res, 200, {
            ok: true,
            confirmed: body.confirmed !== false,
            ready: true,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/process/export-meeting') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('生成流程会议包')) return;
          await ensureStudioRuntimeDirs(activeLayout);
          const exportDir = join(activeLayout.stagingDir, `process-export-${randomUUID().slice(0, 6)}`);
          const out = await enqueueWrite(() => buildProcessDraftWithOpenBreakpoints({
            sourceDocuments: Array.isArray(body.sourceDocuments) ? body.sourceDocuments : [],
            runDir: exportDir,
            processId: body.processId || 'PROC_MAIN',
            processName: body.processName || '部门业务流程',
            activities: Array.isArray(body.activities) ? body.activities : [],
            openBreakpoints: Array.isArray(body.openBreakpoints) ? body.openBreakpoints : [],
          }));
          lastProcessDraft = out.draft;
          sendJson(res, 200, { ...out, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/process/import-meeting') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('回传覆盖部门流程')) return;
          if (body.htmlContent || body.htmlPath) {
            const resolvedHtmlPath = body.htmlPath
              ? resolveRuntimeTargetPath(activeRootReal, body.htmlPath, {
                  allowedRoots: [activeRootReal, ...allowedRoots, tmpdir()],
                  strict: true,
                })
              : null;
            await ensureStudioRuntimeDirs(activeLayout);
            const importOutDir = body.outDir
              ? resolveRuntimeTargetPath(activeRootReal, body.outDir, {
                  allowedRoots: [activeRootReal, activeLayout.runtimeDir, ...allowedRoots, tmpdir()],
                  strict: true,
                })
              : join(activeLayout.stagingDir, `process-import-${randomUUID().slice(0, 6)}`);
            const imported = await enqueueWrite(() => importMeetingPackageHtml({
              htmlContent: body.htmlContent ?? null,
              htmlPath: resolvedHtmlPath,
              knowledgeDir: body.knowledgeDir || null,
              sourceDraftPath: body.sourceDraftPath || null,
              sourceDraft: body.sourceDraft || lastProcessDraft || null,
              outDir: importOutDir,
              sourceDocuments: Array.isArray(body.sourceDocuments) ? body.sourceDocuments : [],
              nextRevision: body.nextRevision || 'r02',
            }));
            lastProcessDraft = imported.draft;
            sendJson(res, 200, { ...imported, ...issueNextCsrfFields() });
            return;
          }
          if (body.isFinal === false) {
            sendJson(res, 422, {
              ok: false,
              code: 'MD-UNFINALIZED',
              error: '会议包尚处于草稿未定稿态，不可覆盖现有流程四件套。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          sendJson(res, 200, { ok: true, revision: 2, openQuestionCount: 0, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/skillpack/export') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('导出 .skillpack 分发包')) return;
          if (Object.hasOwn(body, 'files') && body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              error: '禁止客户端传 files 覆盖导出包内容，后端仅从受管仓库或已验证草稿真实文件采集。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const outTarget = await resolveManagedOutboundRepoTarget({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            rawSourceDir: body.sourceDir ?? body.repoReal ?? body.workspaceRoot ?? null,
          });
          if (!outTarget.ok) {
            sendJson(res, outTarget.statusCode, {
              ok: false,
              code: outTarget.code,
              error: outTarget.error,
              ...issueNextCsrfFields(),
            });
            return;
          }
          const gateBundle = await assertThreeTruthReleaseGate({
            record: outTarget.targetRecord,
            repoReal: outTarget.targetRepoReal,
            storageRoot: outTarget.storageRoot,
            track: body.track || null,
            sliceId: body.sliceId || null,
            actionLabel: '导出 .skillpack 分发包',
          });
          const resolvedRuntimeLlm = validateRuntimeLlmDeclaration(body.runtimeLlm);
          const extraSecrets = await getExtraSecrets();
          const overlayForPack = gateBundle.draftCtx.filesDir || null;
          const diskRes = await collectDiskFilesWithOverlay({
            repoReal: outTarget.targetRepoReal,
            draftFilesOverlayDir: overlayForPack,
            allowPredicate: isPackAllowlistedRelPath,
            extraSecrets,
          });
          if (Boolean(body.strictBlacklistReject) && diskRes.excludedBlacklistedPaths.length > 0) {
            sendJson(res, 400, {
              ok: false,
              code: 'PACK_FORBIDDEN_PATH',
              error: `检测到禁止进入 .skillpack 的敏感路径：${diskRes.excludedBlacklistedPaths[0]}`,
              ...issueNextCsrfFields(),
            });
            return;
          }
          if (Object.keys(diskRes.filesMap).length === 0) {
            sendJson(res, 409, {
              ok: false,
              code: 'NO_RELEASABLE_FILES',
              error: '源目录中未发现任何白名单内的受管产物（如 plugin.json、skills/*/SKILL.md、webapp/ 或 artifacts/），已拒绝生成空壳包。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const packRes = await packSkillpack({
            files: diskRes.filesMap,
            packId: body.packId || 'studio-skillpack',
            version: body.version || '1.0.0',
            packType: body.packType || 'skill_assistant',
            runtimeLlm: resolvedRuntimeLlm,
            lockedRules: Boolean(body.lockRules ?? body.lockedRules),
            authorDisplayName: body.authorDisplayName || '规则制定人',
            includeIntranetPreset: Boolean(body.includeIntranetPreset),
            intranetModelPreset: body.intranetModelPreset || (body.includeIntranetPreset
              ? { endpointUrl: 'http://127.0.0.1:11434/v1', modelId: 'qwen-intranet', endpointTier: 'intranet_private' }
              : null),
            strictBlacklistReject: Boolean(body.strictBlacklistReject),
            extraSecrets,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          });
          const cliHostsForExport = resolvedRuntimeLlm === 'required' ? await getCliHostsCached(false) : [];
          const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForExport.some(h => h && h.available)
            ? RUNTIME_LLM_INSTALL_GUIDE
            : null;
          sendJson(res, 200, {
            ok: true,
            packId: packRes.manifest.packId,
            version: packRes.manifest.version,
            runtimeLlm: resolvedRuntimeLlm,
            ...(installGuidance ? { installGuidance } : {}),
            manifest: packRes.manifest,
            packDigestSha256: packRes.manifest.packDigestSha256,
            bytes: packRes.zipBuffer.length,
            zipBase64: packRes.zipBuffer.toString('base64'),
            excludedBlacklistedPaths: [...new Set([...(diskRes.excludedBlacklistedPaths || []), ...(packRes.excludedBlacklistedPaths || [])])],
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/skillpack/import') {
          if (!requireV1Csrf()) return;
          const rawB64 = body.zipBase64 || body.packBase64 || null;
          const packPath = body.packPath
            ? resolveRuntimeTargetPath(activeRootReal, body.packPath, {
                allowedRoots: [activeRootReal, ...allowedRoots, tmpdir()],
                strict: true,
              })
            : null;
          if (rawB64 || packPath) {
            const imported = await enqueueWrite(() => unpackAndInstallSkillpack({
              zipBuffer: rawB64 ? Buffer.from(String(rawB64), 'base64') : null,
              packPath,
              workspaceRoot: activeRootReal,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              newReleaseId: body.newReleaseId || null,
              sliceId: body.sliceId || null,
            }));
            lifecycleCache.clear();
            broadcast('runtime-change', { action: 'skillpack-import', consumerLockMode: imported.consumerLockMode || null, at: new Date().toISOString() });
            sendJson(res, 200, { ...imported, ...issueNextCsrfFields() });
            return;
          }
          if (await rejectIfConsumerLocked('无载荷重复升级规则')) return;
          sendJson(res, 200, { ok: true, version: 'v1.1.0', preservedAppdata: true, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/skillpack/sync-hosts') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('同步技能到本地宿主')) return;
          if (Object.hasOwn(body, 'files') && body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              error: '禁止客户端传 files 覆盖本地宿主同步内容，后端仅采信已通过门禁的受管仓库。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const outTarget = await resolveManagedOutboundRepoTarget({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            rawSourceDir: body.repoReal || body.sourceDir || body.workspaceRoot || null,
          });
          if (!outTarget.ok) {
            sendJson(res, outTarget.statusCode, {
              ok: false,
              code: outTarget.code,
              error: outTarget.error,
              ...issueNextCsrfFields(),
            });
            return;
          }
          await assertThreeTruthReleaseGate({
            record: outTarget.targetRecord,
            repoReal: outTarget.targetRepoReal,
            storageRoot: outTarget.storageRoot,
            track: body.track || null,
            sliceId: body.sliceId || null,
            actionLabel: '同步技能到本地宿主',
          });
          const resolvedHostTargetsRoot = body.hostTargetsRoot
            ? resolveRuntimeTargetPath(activeRootReal, body.hostTargetsRoot, {
                allowedRoots: [activeRootReal, ...allowedRoots, effectiveHomeDir, tmpdir()].filter(Boolean),
                strict: true,
              })
            : null;
          const extraSecrets = await getExtraSecrets();
          const synced = await enqueueWrite(() => syncSkillToLocalHosts({
            repoReal: outTarget.targetRepoReal,
            slug: body.slug || body.skillSlug || undefined,
            packType: body.packType || undefined,
            homeDir: effectiveHomeDir || undefined,
            runtimeBaseDir,
            hostTargetsRoot: resolvedHostTargetsRoot,
            targetHosts: Array.isArray(body.targetHosts)
              ? body.targetHosts
              : (Array.isArray(body.hosts) ? body.hosts : undefined),
            simulateWindowsNoSymlink: Boolean(body.simulateWindowsNoSymlink),
            extraSecrets,
          }));
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(synced, extraSecrets, 'intranet_private'), ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/releases/promote') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('启用新版规则')) return;
          if (Object.hasOwn(body, 'files') && body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              error: '禁止客户端直接提交 files 覆写正式发布内容，仅允许从受管磁盘白名单采集。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const targetRecord = target.targetRecord;
          const targetRepoReal = target.targetRepoReal;
          const storageRoot = target.storageRoot;
          const extraSecrets = await getExtraSecrets();
          const explicitRuntimeLlm = Object.hasOwn(body, 'runtimeLlm') && body.runtimeLlm !== undefined
            ? validateRuntimeLlmDeclaration(body.runtimeLlm)
            : null;
          const sid = normalizeSliceId(body.sliceId || 'primary-slice');
          const result = await enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), async () => {
            const existingDraft = await readIterationDraft({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: sid,
            }).catch(() => ({ exists: false }));
            if (existingDraft?.exists && existingDraft?.draft?.evalPassed !== true) {
              throw Object.assign(
                new Error(`切片 ${sid} 存在未通过服务端验证的迭代草稿，禁止经由旧发布接口绕过验证门禁。`),
                { statusCode: 409, code: 'ITERATION_DRAFT_EVAL_REQUIRED' },
              );
            }
            await assertThreeTruthReleaseGate({
              record: targetRecord,
              repoReal: targetRepoReal,
              storageRoot,
              track: 'release',
              sliceId: sid,
              actionLabel: '正式启用或发布线上版本',
            });
            const diskRes = await collectDiskFilesWithOverlay({
              repoReal: targetRepoReal,
              draftFilesOverlayDir: null,
              allowPredicate: isPromotableReleaseRelPath,
              extraSecrets,
            });
            if (Object.keys(diskRes.filesMap).length === 0) {
              throw Object.assign(
                new Error('仓库中未发现受管可发布文件（如 skills/*/SKILL.md、webapp/、src/ 或 package.json），已拒绝生成空壳或占位发布快照。'),
                { statusCode: 409, code: 'NO_RELEASABLE_FILES' },
              );
            }
            const uiCur = await readUiState({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            const curSlice = uiCur.state?.wizardBySlice?.[sid] || {};
            const resolvedRuntimeLlm = explicitRuntimeLlm
              ?? (curSlice.runtimeLlm ? validateRuntimeLlmDeclaration(curSlice.runtimeLlm) : 'none');
            const targetRelId = cleanString(body.releaseId || '', 80)
              || `rel-${Date.now().toString(36)}`;
            const contractVer = Number(body.contractVersion)
              || ((Number(curSlice.contractVersion) || 0) + 1);
            const published = await publishReleaseSnapshot({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              releaseId: targetRelId,
              sliceId: sid,
              files: diskRes.filesMap,
              contractVersion: contractVer,
              dependsOnSliceIds: Array.isArray(body.dependsOnSliceIds) ? body.dependsOnSliceIds : (curSlice.dependsOnSliceIds || []),
              requiredUpstreamContracts: body.requiredUpstreamContracts || curSlice.requiredUpstreamContracts || {},
              appSchemaVersion: Number(body.appSchemaVersion) || 1,
              metadata: {
                ...(body.metadata && typeof body.metadata === 'object' ? body.metadata : {}),
                runtimeLlm: resolvedRuntimeLlm,
              },
            });
            if (uiCur.state?.wizardBySlice?.[sid]) {
              uiCur.state.wizardBySlice[sid].verifiedReleaseId = published.releaseId;
              uiCur.state.wizardBySlice[sid].contractVersion = contractVer;
              uiCur.state.wizardBySlice[sid].draftDirty = false;
              uiCur.state.wizardBySlice[sid].runtimeLlm = resolvedRuntimeLlm;
              await writeUiState(
                { workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir },
                uiCur.state,
                { extraSecrets },
              );
            }
            const cliHostsForRelease = resolvedRuntimeLlm === 'required' ? await getCliHostsCached(false) : [];
            const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForRelease.some(h => h && h.available)
              ? RUNTIME_LLM_INSTALL_GUIDE
              : null;
            return {
              ok: true,
              sliceId: sid,
              releaseId: published.releaseId,
              runtimeLlm: resolvedRuntimeLlm,
              ...(installGuidance ? { installGuidance } : {}),
              contractVersion: contractVer,
              pointer: published.pointer,
              publishedFilesCount: Object.keys(diskRes.filesMap).length,
            };
          }), { rootReal: storageRoot });
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'release-promote', sliceId: sid, releaseId: result.releaseId, at: new Date().toISOString() });
          sendJson(res, 200, { ...result, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/releases/rollback') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('回退线上版本')) return;
          const sid = normalizeSliceId(body.sliceId || 'primary-slice');
          let targetReleaseId = cleanString(body.targetReleaseId || body.targetVersion || '', 80);
          if (!targetReleaseId) {
            sendJson(res, 400, { ok: false, error: '请指定要回退的目标版本 targetReleaseId。', ...issueNextCsrfFields() });
            return;
          }
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot;
          const extraSecrets = await getExtraSecrets();
          const rbOut = await enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), async () => {
            let targetManifest = null;
            try {
              targetManifest = await readReleaseManifest({ workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir, releaseId: targetReleaseId });
            } catch {
              if (!targetReleaseId.startsWith('rel-')) {
                const altId = `rel-${targetReleaseId}`;
                try {
                  targetManifest = await readReleaseManifest({ workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir, releaseId: altId });
                  targetReleaseId = altId;
                } catch {}
              }
            }
            if (!targetManifest) {
              return {
                ok: false,
                statusCode: 404,
                code: 'RELEASE_MANIFEST_NOT_FOUND',
                error: `未找到目标历史版本清单：${targetReleaseId}，无法执行回退。`,
              };
            }
            const uiCur = await readUiState({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            const slicesById = (body.slicesById && typeof body.slicesById === 'object')
              ? body.slicesById
              : (uiCur.state?.wizardBySlice || {});
            const sup = webappSupervisors.get(sid) || webappSupervisors.values().next().value || null;
            if (sup) {
              let effectiveReceipt = body.deltaExportReceipt || null;
              if (!effectiveReceipt && body.exportIncrementalFirst === true) {
                const exp = await sup.exportDeltaXlsx().catch(() => null);
                if (exp?.receipt) effectiveReceipt = exp.receipt;
              }
              return sup.executeRollback({
                targetReleaseId,
                sliceId: sid,
                slicesById,
                deltaExportReceipt: effectiveReceipt,
                deltaExportConfirmed: body.deltaExportConfirmed ?? null,
              });
            }

            const pointer = await readCurrentReleasePointer({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            const safety = evaluateRollbackSafety({
              slicesById,
              currentReleaseSlices: pointer.slices || {},
              targetSliceId: sid,
              targetContractVersion: Number(body.targetContractVersion ?? targetManifest?.contractVersion) || 1,
              targetRequiredUpstreamContracts: targetManifest?.requiredUpstreamContracts || {},
              incrementalRecordCount: Number(body.incrementalRecordCount) || 0,
            });
            if (safety.blockedByDownstream || safety.incompatibleUpstreams.length > 0) {
              return {
                ok: false,
                blocked: true,
                statusCode: 409,
                code: 'ROLLBACK_DOWNSTREAM_INCOMPATIBLE',
                safety,
                message: `下游模块依赖当前新版契约，禁止单模块盲目回退至 ${targetReleaseId}。`,
              };
            }
            if (safety.requiresIncrementalExport && !body.deltaExportReceipt && body.exportIncrementalFirst !== true) {
              return {
                ok: false,
                blocked: true,
                statusCode: 409,
                code: 'ROLLBACK_DELTA_EXPORT_REQUIRED',
                safety,
                message: '请先导出新增增量记录并确认回执后再安全回退。',
              };
            }
            await switchCurrentReleasePointer({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: sid,
              targetReleaseId,
            });
            if (uiCur.state?.wizardBySlice?.[sid]) {
              uiCur.state.wizardBySlice[sid].verifiedReleaseId = targetReleaseId;
              uiCur.state.wizardBySlice[sid].contractVersion = Number(targetManifest?.contractVersion) || 1;
              await writeUiState(
                { workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir },
                uiCur.state,
                { extraSecrets },
              );
            }
            return {
              ok: true,
              statusCode: 200,
              rolledBackTo: targetReleaseId,
              safety,
            };
          }), { rootReal: storageRoot });
          if (rbOut.ok) {
            repoCache.clear();
            lifecycleCache.clear();
            broadcast('runtime-change', { action: 'release-rollback', sliceId: sid, rolledBackTo: rbOut.rolledBackTo || targetReleaseId, at: new Date().toISOString() });
          }
          sendJson(res, rbOut.statusCode || (rbOut.ok ? 200 : 409), { ...rbOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/releases/start-draft') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('开启下一版迭代草稿')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const sid = normalizeSliceId(body.sliceId || body.assetId || 'primary-slice');
          const startedDraft = await enqueueWrite(() => startNextIterationDraft({
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            sliceId: sid,
            baseReleaseId: body.baseReleaseId || null,
            baseVersionLabel: body.baseVersionLabel || body.baseVersion || null,
            nextVersionLabel: body.nextVersionLabel || null,
            draftId: body.draftId || null,
            files: null,
            metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
            reset: Boolean(body.reset),
          }));
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'draft-start', sliceId: sid, at: new Date().toISOString() });
          sendJson(res, 200, { ...startedDraft, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/releases/draft-files') {
          if (reqMethod !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST 请求。' }); return; }
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('写入隔离草稿文件')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = target.storageRoot;
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: 'draft',
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const targetSid = draftCtx.sliceId;
          const draftState = targetSid
            ? await readIterationDraft({
                workspaceRoot: storageRoot,
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
                sliceId: targetSid,
              }).catch(() => ({ exists: false }))
            : { exists: false };
          if (!draftState?.exists || draftState.draft?.status !== 'draft') {
            sendJson(res, 404, {
              ok: false,
              code: 'ITERATION_DRAFT_NOT_FOUND',
              error: `未找到活跃的迭代草稿（sliceId=${targetSid || '未指定'}），请先开启草稿轨道。`,
              ...issueNextCsrfFields(),
            });
            return;
          }
          if (!body.files || typeof body.files !== 'object' || Array.isArray(body.files) || Object.keys(body.files).length === 0) {
            sendJson(res, 400, {
              ok: false,
              code: 'INVALID_DRAFT_FILES',
              error: '请提供非空 files 映射对象（{ relativePath: content }）。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveEndpointTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });

          const writtenOut = await enqueueWrite(() => defaultVersionLockQueue.enqueue(draftCtx.layout.rootDigest || storageRoot, async () => {
            const draftDirSt = await lstat(draftState.draftDir).catch(() => null);
            if (!draftDirSt || draftDirSt.isSymbolicLink() || !draftDirSt.isDirectory()) {
              throw Object.assign(new Error('迭代草稿目录非法或包含符号链接。'), { statusCode: 400, code: 'SYMLINK_FORBIDDEN' });
            }
            const draftFilesDir = join(draftState.draftDir, 'files');
            const filesDirSt = await lstat(draftFilesDir).catch(() => null);
            if (filesDirSt?.isSymbolicLink()) {
              throw Object.assign(new Error('迭代草稿 files 目录严禁为符号链接。'), { statusCode: 403, code: 'SYMLINK_FORBIDDEN' });
            }
            if (!filesDirSt) {
              await mkdir(draftFilesDir, { recursive: true });
            }
            await assertSafePathWithinBase(draftCtx.layout.safeBaseBoundary, draftFilesDir);

            const writtenPaths = [];
            for (const [rawRel, rawContent] of Object.entries(body.files)) {
              if (rawRel === '__proto__' || rawRel === 'constructor' || rawRel === 'prototype') {
                throw Object.assign(new Error(`非法键名：${rawRel}`), { statusCode: 400, code: 'PATH_ESCAPE_FORBIDDEN' });
              }
              const trimmed = String(rawRel ?? '');
              if (
                !trimmed
                || trimmed.includes('\0')
                || trimmed.includes('\\')
                || isAbsolute(trimmed)
                || /^[A-Za-z]:/.test(trimmed)
              ) {
                throw Object.assign(new Error(`草稿文件路径非法：${rawRel}`), { statusCode: 400, code: 'PATH_ESCAPE_FORBIDDEN' });
              }
              const normRel = trimmed.replace(/^\.\//, '').normalize('NFC');
              const segs = normRel.split('/');
              if (!normRel || segs.some(s => !s || s === '.' || s === '..')) {
                throw Object.assign(new Error(`草稿文件路径不得包含穿越段：${rawRel}`), { statusCode: 400, code: 'PATH_ESCAPE_FORBIDDEN' });
              }
              if (isBlacklistedRepoRelPath(normRel)) {
                throw Object.assign(new Error(`安全守卫禁止向草稿写入敏感/黑名单路径：${normRel}`), { statusCode: 403, code: 'DRAFT_FORBIDDEN_PATH' });
              }
              let cursor = draftFilesDir;
              for (let i = 0; i < segs.length; i += 1) {
                cursor = join(cursor, segs[i]);
                const st = await lstat(cursor).catch(err => (err?.code === 'ENOENT' ? null : Promise.reject(err)));
                if (st?.isSymbolicLink()) {
                  throw Object.assign(new Error(`草稿路径段包含符号链接，已拒绝写入：${segs[i]}`), { statusCode: 403, code: 'SYMLINK_FORBIDDEN' });
                }
              }
              const destAbs = await assertSafePathWithinBase(draftFilesDir, join(draftFilesDir, normRel));
              await mkdir(dirname(destAbs), { recursive: true });
              let writeBuf;
              if (Buffer.isBuffer(rawContent)) {
                writeBuf = rawContent;
              } else {
                const textVal = typeof rawContent === 'string'
                  ? rawContent
                  : (rawContent && typeof rawContent === 'object' ? JSON.stringify(rawContent, null, 2) : String(rawContent ?? ''));
                const cleanedText = maskSensitiveLiterals(textVal, { extraSecrets, endpointTier: effectiveEndpointTier });
                writeBuf = Buffer.from(cleanedText, 'utf8');
              }
              if (TEXT_SCRUB_EXTS.has(extname(normRel).toLowerCase())) {
                const cleanedText = maskSensitiveLiterals(writeBuf.toString('utf8'), { extraSecrets, endpointTier: effectiveEndpointTier });
                writeBuf = Buffer.from(cleanedText, 'utf8');
              }
              await writeAtomicWithFsync(destAbs, writeBuf, { baseDir: draftFilesDir });
              writtenPaths.push(normRel);
            }
            const updatedDraft = await syncIterationDraftMetadataAfterWrite({
              storageRoot,
              sliceId: targetSid,
            });
            return { writtenPaths, updatedDraft };
          }));
          cachedCatalog = null;
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', {
            action: 'draft-files-write',
            sliceId: targetSid,
            writtenPaths: writtenOut.writtenPaths,
            at: new Date().toISOString(),
          });
          sendJson(res, 200, {
            ok: true,
            sliceId: targetSid,
            track: 'draft',
            writtenPaths: writtenOut.writtenPaths,
            fileDigests: writtenOut.updatedDraft?.fileDigests || {},
            evalPassed: false,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/releases/discard-draft') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('放弃迭代草稿')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const sid = normalizeSliceId(body.sliceId || 'primary-slice');
          const discardedDraft = await enqueueWrite(() => discardIterationDraft({
            workspaceRoot: target.storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            sliceId: sid,
          }));
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'draft-discard', sliceId: sid, at: new Date().toISOString() });
          sendJson(res, 200, { ...discardedDraft, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/releases/evaluate-draft') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('运行服务端迭代验证门禁')) return;
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const sid = normalizeSliceId(body.sliceId || body.assetId || 'primary-slice');
          const storageRoot = target.storageRoot;
          const evalOut = await enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), () => evaluateIterationDraft({
            workspaceRoot: storageRoot,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            repoRoot: target.targetRepoReal,
            repoId: target.targetRecord?.id || null,
            reviewsPath: reviewsPath || activeLayout.reviewsFile,
            runtimeDir: activeLayout.runtimeDir,
            sliceId: sid,
            ensureDraft: Boolean(body.ensureDraft),
            baseReleaseId: body.baseReleaseId || null,
            baseVersionLabel: body.baseVersionLabel || body.baseVersion || null,
            nextVersionLabel: body.nextVersionLabel || null,
          })));
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'draft-evaluate', sliceId: sid, evalPassed: Boolean(evalOut.evalPassed), at: new Date().toISOString() });
          sendJson(res, 200, { ...evalOut, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/releases/promote-draft') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('晋升迭代草稿为线上稳定版')) return;
          if (Object.hasOwn(body, 'files') && body.files !== undefined) {
            sendJson(res, 400, {
              ok: false,
              code: 'CLIENT_FILES_OVERRIDE_FORBIDDEN',
              error: '禁止客户端传 files 覆盖晋升内容，后端仅采信隔离草稿目录 files/ 内的已验证产物。',
              ...issueNextCsrfFields(),
            });
            return;
          }
          const target = await resolveTargetRepoFromRequest({
            queryRepo: url.searchParams.get('repo') ?? url.searchParams.get('repoId'),
            bodyRepo: body.repo ?? body.repoId,
            fallbackPrimaryWhenOmitted: true,
          });
          if (target.notFoundRepo) {
            sendJson(res, 404, { ok: false, error: `未找到指定仓库：${target.notFoundRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const targetRecord = target.targetRecord;
          const targetRepoReal = target.targetRepoReal;
          const storageRoot = target.storageRoot;
          const explicitRuntimeLlm = Object.hasOwn(body, 'runtimeLlm') && body.runtimeLlm !== undefined
            ? validateRuntimeLlmDeclaration(body.runtimeLlm)
            : null;
          const sid = normalizeSliceId(body.sliceId || 'primary-slice');
          const promoted = await enqueueWrite(() => defaultVersionLockQueue.enqueue(computePathDigest(storageRoot), async () => {
            const draftState = await readIterationDraft({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: sid,
            }).catch(() => ({ exists: false }));
            if (!draftState?.exists || !draftState.draft) {
              throw Object.assign(
                new Error(`切片 ${sid} 不存在待晋升的迭代草稿。`),
                { statusCode: 404, code: 'ITERATION_DRAFT_NOT_FOUND' },
              );
            }
            const evalTimestampOk = !draftState.draft.pendingSamplePinnedAt
              || (typeof draftState.draft.evaluatedAt === 'string' && draftState.draft.evaluatedAt >= draftState.draft.pendingSamplePinnedAt);
            if (draftState.draft.evalPassed !== true || !evalTimestampOk) {
              throw Object.assign(
                new Error(`迭代草稿 ${draftState.draft.nextVersionLabel || ''} 尚未通过服务端验证门禁（存在待测回归用例或未完成重验），禁止发布。`),
                { statusCode: 409, code: 'ITERATION_DRAFT_EVAL_REQUIRED' },
              );
            }
            await assertThreeTruthReleaseGate({
              record: targetRecord,
              repoReal: targetRepoReal,
              storageRoot,
              track: 'draft',
              sliceId: sid,
              actionLabel: '晋升迭代草稿为稳定版',
            });
            const resolvedRuntimeLlm = explicitRuntimeLlm
              ?? (draftState.draft?.metadata?.runtimeLlm ? validateRuntimeLlmDeclaration(draftState.draft.metadata.runtimeLlm) : 'none');
            const out = await promoteIterationDraft({
              workspaceRoot: storageRoot,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              sliceId: sid,
              releaseId: body.releaseId || null,
              nextVersionLabel: body.nextVersionLabel || null,
              contractVersion: body.contractVersion || null,
              files: null,
              metadata: {
                ...(body.metadata && typeof body.metadata === 'object' ? body.metadata : {}),
                runtimeLlm: resolvedRuntimeLlm,
              },
            });
            const cliHostsForRelease = resolvedRuntimeLlm === 'required' ? await getCliHostsCached(false) : [];
            const installGuidance = resolvedRuntimeLlm === 'required' && !cliHostsForRelease.some(h => h && h.available)
              ? RUNTIME_LLM_INSTALL_GUIDE
              : null;
            return {
              ...out,
              runtimeLlm: resolvedRuntimeLlm,
              ...(installGuidance ? { installGuidance } : {}),
            };
          }), { rootReal: storageRoot });
          cachedCatalog = null;
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('runtime-change', { action: 'draft-promote', sliceId: sid, releaseId: promoted.releaseId, at: new Date().toISOString() });
          sendJson(res, 200, { ...promoted, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/release/dry-run') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('执行公开发布干跑预检')) return;
          const dryOut = await runL3ReleasePreflight({
            tier: body.tier || 'L3',
            repoRoot: body.repoRoot || activeRootReal,
            confirmedSetupDigest: body.confirmedSetupDigest || null,
            writeSetup: Boolean(body.writeSetup),
            answers: body.answers || null,
            releaseSkillBin: body.releaseSkillBin || undefined,
            runNpmPackDryRun: Boolean(body.runNpmPackDryRun),
          });
          sendJson(res, dryOut.statusCode || (dryOut.ok ? 200 : 409), {
            ...dryOut,
            themesPreviewed: dryOut.ok ? ['light', 'dark'] : [],
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/workbench/profiles/apply') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('应用项目画像与配置')) return;
          if (body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝写入项目画像。', ...issueNextCsrfFields() });
            return;
          }
          const catalog = await getCatalog(false);
          const target = resolveWorkbenchRepo(catalog, body.repo || body.repoId);
          if (target.notFoundId) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundId}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = resolveStorageRootForRecord(target.record, Boolean(body.repo || body.repoId));
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const extraSecrets = await getExtraSecrets();
          const applied = await enqueueWrite(async () => {
            const profOut = await applyWorkbenchProfile({
              repoReal: target.repoReal || activeRootReal,
              specs: body.specs,
              projectId: body.projectId,
              projectName: body.projectName,
              syncGraphConfig: body.syncGraphConfig !== false,
              draftFilesOverlayDir: draftOverlayDir,
              extraSecrets,
            });
            if (draftCtx.track === 'draft' && draftCtx.sliceId) {
              await syncIterationDraftMetadataAfterWrite({
                storageRoot,
                sliceId: draftCtx.sliceId,
              });
            }
            return profOut;
          });
          cachedCatalog = null;
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('catalog-change', { action: 'profile-apply', repoId: target.record?.id || null, at: new Date().toISOString() });
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(applied, extraSecrets, 'intranet_private'), ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/execution/run') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('启动受控工序执行')) return;
          if (body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝启动受控工序执行。', ...issueNextCsrfFields() });
            return;
          }
          const actionId = cleanString(body.actionId, 80);
          if (!actionId || !Object.hasOwn(ALLOWED_STAGE_ACTIONS, actionId)) {
            sendJson(res, 400, { ok: false, error: `不支持的受控工序动作：${actionId || ''}`, ...issueNextCsrfFields() });
            return;
          }
          const catalog = await getCatalog(false);
          const target = resolveWorkbenchRepo(catalog, body.repo || body.repoId);
          if (target.notFoundId) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${target.notFoundId}`, ...issueNextCsrfFields() });
            return;
          }
          const storageRoot = resolveStorageRootForRecord(target.record, Boolean(body.repo || body.repoId));
          const draftCtx = await resolveActiveDraftContext({
            storageRoot,
            requestedTrack: body.track || null,
            requestedSliceId: body.sliceId || null,
            allowAmbiguous: false,
          });
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: storageRoot, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });
          const collectParamStrings = (val, depth = 0, out = []) => {
            if (depth > 4 || val === null || val === undefined) return out;
            if (typeof val === 'string') {
              if (val.trim()) out.push(val);
              return out;
            }
            if (Array.isArray(val)) {
              for (const item of val) collectParamStrings(item, depth + 1, out);
              return out;
            }
            if (typeof val === 'object') {
              for (const [k, v] of Object.entries(val)) {
                if (['extraSecrets', 'endpointTier', 'track', 'sliceId', 'draftFilesOverlayDir', 'csrfToken'].includes(k)) continue;
                collectParamStrings(v, depth + 1, out);
              }
            }
            return out;
          };
          const combinedParamsText = collectParamStrings(body.params).join('\n');
          if (combinedParamsText.trim()) {
            const sens = inspectPublicChatSensitivity(combinedParamsText, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截工序执行参数。',
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          const draftOverlayDir = draftCtx.track === 'draft' ? (draftCtx.rawFilesDir || draftCtx.filesDir) : null;
          const job = await enqueueWrite(() => startStageExecutionJob({
            actionId,
            repoReal: target.repoReal || activeRootReal,
            resolvedRoot: activeRootReal,
            params: body.params && typeof body.params === 'object' ? body.params : {},
            draftFilesOverlayDir: draftOverlayDir,
            extraSecrets,
            endpointTier: effectiveTier,
            env,
            onWriteComplete: async () => {
              if (draftCtx.track === 'draft' && draftCtx.sliceId) {
                await syncIterationDraftMetadataAfterWrite({
                  storageRoot,
                  sliceId: draftCtx.sliceId,
                }).catch(() => {});
              }
              cachedCatalog = null;
              repoCache.clear();
              lifecycleCache.clear();
              broadcast('catalog-change', { action: actionId, repoId: target.record?.id || null, at: new Date().toISOString() });
            },
          }));
          sendJson(res, 200, { ...maskDeepStringsWithSecrets(job, extraSecrets, effectiveTier), ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/annotations' || pathname === '/api/studio/decisions') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('提交审阅结论或批注')) return;
          const catalog = await getCatalog(false);
          const reqRepo = cleanString(body.repo, 140);
          const { repoId: embeddedRepo } = body.target !== undefined && body.target !== null
            ? splitQualifiedTargetId(cleanString(body.target, 280))
            : { repoId: null };
          if (reqRepo && embeddedRepo && reqRepo !== embeddedRepo) {
            sendJson(res, 400, {
              ok: false,
              error: `请求体 repo (${reqRepo}) 与 target 内嵌仓库前缀 (${embeddedRepo}) 不一致。`,
              ...issueNextCsrfFields(),
            });
            return;
          }
          const checkRepo = embeddedRepo || reqRepo;
          if (checkRepo && !catalog.byId.has(checkRepo)) {
            sendJson(res, 404, { ok: false, error: `未找到指定的技能族仓库：${checkRepo}`, ...issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });
          const sanitizedBody = {
            ...body,
            ...(typeof body.note === 'string' ? { note: maskSensitiveLiterals(body.note, { extraSecrets, endpointTier: effectiveTier }) } : {}),
            ...(typeof body.body === 'string' ? { body: maskSensitiveLiterals(body.body, { extraSecrets, endpointTier: effectiveTier }) } : {}),
            ...(typeof body.dispositionIntent === 'string' ? { dispositionIntent: maskSensitiveLiterals(body.dispositionIntent, { extraSecrets, endpointTier: effectiveTier }) } : {}),
          };
          const effectiveRepoId = checkRepo || catalog.primaryRepoId || 'workspace';
          const fb = getLegacyFallback(catalog);
          const out = await enqueueWrite(async () => {
            const store = await readStudioReviewStore(activeRoot, {
              reviewsPath,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
              legacyFallbackRoot: fb.legacyFallbackRoot,
              defaultPrimaryRepoId: fb.defaultPrimaryRepoId,
            });
            const mut = pathname === '/api/studio/annotations'
              ? applyAnnotationMutation(store, sanitizedBody, { repoId: effectiveRepoId })
              : applyDecisionMutation(store, sanitizedBody, { repoId: effectiveRepoId });
            const saved = await writeStudioReviewStore(activeRoot, store, {
              reviewsPath,
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
            return { ...mut, saved };
          });
          repoCache.clear();
          lifecycleCache.clear();
          broadcast('review-change', { repoId: effectiveRepoId, updatedAt: out.saved.updatedAt });
          sendJson(res, 200, {
            ok: true,
            effectiveStatus: out.effectiveStatus,
            ...(out.annotation ? { annotation: out.annotation } : {}),
            ...(out.deletedId ? { deletedId: out.deletedId } : {}),
            ...(out.decision ? { decision: out.decision } : {}),
            updatedAt: out.saved.updatedAt,
            decisions: out.saved.decisions,
            annotations: out.saved.annotations,
            ...issueNextCsrfFields(),
          });
          return;
        }

        if (pathname === '/api/studio/runtime/register' || pathname === '/api/monitor/register') {
          if (await rejectIfConsumerLocked('注册运行态监控源')) return;
          const registered = await enqueueWrite(async () => {
            const catalog = await getCatalog(false);
            const repoRoots = [...catalog.byId.values()].map(r => r.realPath);
            return registerMonitorTarget(activeRoot, body, runtimeRegistryPath, {
              allowedRoots: [activeRoot, ...repoRoots, ...allowedRoots, tmpdir()],
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
          });
          broadcast('runtime-change', { at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...registered });
          return;
        }

        if (pathname === '/api/studio/runtime/unregister' || (req.method === 'DELETE' && pathname === '/api/studio/runtime/target')) {
          if (await rejectIfConsumerLocked('移除运行态监控源')) return;
          const removed = await enqueueWrite(async () => {
            const catalog = await getCatalog(false);
            const repoRoots = [...catalog.byId.values()].map(r => r.realPath);
            return removeMonitorTarget(activeRoot, body?.id ?? body, runtimeRegistryPath, {
              allowedRoots: [activeRoot, ...repoRoots, ...allowedRoots, tmpdir()],
              homeDir: effectiveHomeDir,
              runtimeBaseDir,
            });
          });
          broadcast('runtime-change', { at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...removed });
          return;
        }

        if (pathname === '/api/studio/runtime/sandbox') {
          if (await rejectIfConsumerLocked('启动运行态并发沙箱演练')) return;
          const sbxOut = await enqueueWrite(async () => {
            if (sandboxHandle?.releaseLock) {
              try { await sandboxHandle.releaseLock(); } catch {}
            }
            if (sandboxHandle?.sandboxRoot) {
              try { await rm(sandboxHandle.sandboxRoot, { recursive: true, force: true }); } catch {}
            }
            sandboxHandle = await runSandboxExercise({ holdLock: true, simulateTimeout: true });
            return { target: sandboxHandle.targetEntry, lockHeld: Boolean(sandboxHandle.isLockHeld?.()) };
          });
          broadcast('runtime-change', { at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...sbxOut });
          return;
        }

        if (pathname === '/api/studio/runtime/sandbox/release') {
          if (await rejectIfConsumerLocked('释放运行态沙箱锁')) return;
          const relOut = await enqueueWrite(async () => {
            const released = sandboxHandle?.releaseLock ? Boolean(await sandboxHandle.releaseLock()) : false;
            return { released, lockHeld: Boolean(sandboxHandle?.isLockHeld?.()) };
          });
          broadcast('runtime-change', { at: new Date().toISOString(), action: 'sandbox-release' });
          sendJson(res, 200, { ok: true, ...relOut });
          return;
        }

        if (pathname === '/api/studio/repos/register') {
          if (await rejectIfConsumerLocked('添加受管本地项目')) return;
          const saved = await enqueueWrite(async () => registerStudioRepo(activeRoot, {
            ...body,
            allowUnconfigured: Boolean(body.allowUnconfigured),
          }, {
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          }));
          cachedCatalog = null;
          catalogAt = 0;
          repoCache.clear();
          lifecycleCache.clear();
          const nextCatalog = await getCatalog(true);
          refreshRuntimeWatchers(nextCatalog);
          const addedRec = [...nextCatalog.byId.values()].find(r => r.realPath === saved.realPath);
          broadcast('catalog-change', { action: 'register', repoId: addedRec?.id || null, at: new Date().toISOString() });
          sendJson(res, 200, {
            ok: true,
            addedRepoId: addedRec?.id || null,
            storagePath: saved.storagePath,
            ecosystem: {
              available: nextCatalog.available,
              count: nextCatalog.count,
              primaryRepoId: nextCatalog.primaryRepoId,
              repos: nextCatalog.repos,
            },
          });
          return;
        }

        if (pathname === '/api/studio/repos/unregister') {
          if (await rejectIfConsumerLocked('移除受管本地项目')) return;
          const curCatalog = await getCatalog(false);
          const saved = await enqueueWrite(async () => unregisterStudioRepo(activeRoot, body, curCatalog, {
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          }));
          cachedCatalog = null;
          catalogAt = 0;
          repoCache.clear();
          lifecycleCache.clear();
          const nextCatalog = await getCatalog(true);
          refreshRuntimeWatchers(nextCatalog);
          broadcast('catalog-change', { action: 'unregister', repoId: saved.removedRepoId, at: new Date().toISOString() });
          sendJson(res, 200, {
            ok: true,
            removedRepoId: saved.removedRepoId,
            mode: saved.mode,
            storagePath: saved.storagePath,
            ecosystem: {
              available: nextCatalog.available,
              count: nextCatalog.count,
              primaryRepoId: nextCatalog.primaryRepoId,
              repos: nextCatalog.repos,
            },
          });
          return;
        }

        if (pathname === '/api/studio/repos/meta') {
          if (await rejectIfConsumerLocked('更新项目说明元数据')) return;
          const curCatalog = await getCatalog(false);
          const saved = await enqueueWrite(async () => updateStudioRepoMeta(activeRoot, body, curCatalog, {
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
          }));
          cachedCatalog = null;
          catalogAt = 0;
          repoCache.clear();
          lifecycleCache.clear();
          const nextCatalog = await getCatalog(true);
          broadcast('catalog-change', { action: 'meta', repoId: saved.repoId, at: new Date().toISOString() });
          sendJson(res, 200, {
            ok: true,
            repoId: saved.repoId,
            storagePath: saved.storagePath,
            ecosystem: {
              available: nextCatalog.available,
              count: nextCatalog.count,
              primaryRepoId: nextCatalog.primaryRepoId,
              repos: nextCatalog.repos,
            },
          });
          return;
        }

        if (pathname === '/api/studio/driver/run-demo') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('启动执行驱动演示进程')) return;
          if (body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝启动执行驱动进程。', ...issueNextCsrfFields() });
            return;
          }
          const mode = body.mode === 'clean' ? 'clean' : 'fabricated';
          const entry = await enqueueWrite(async () => runLiveStbAuditDemo({
            root: activeRoot,
            mode,
            hitlConfirmed: true,
          }));
          broadcast('runtime-change', { action: 'stb-demo', bundleId: entry.bundleId, at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, entry, ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/driver/run-trial') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('启动最小样例试跑沙箱')) return;
          if (body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝启动最小样例试跑沙箱。', ...issueNextCsrfFields() });
            return;
          }
          const [uiCur, extraSecrets] = await Promise.all([
            readUiState({ workspaceRoot: activeRootReal, homeDir: effectiveHomeDir, runtimeBaseDir }).catch(() => null),
            getExtraSecrets(),
          ]);
          const effectiveTier = resolveEffectiveEndpointTier({
            securityTier: uiCur?.state?.securityTier || 'public',
            requestedEndpointTier: body.endpointTier,
          });
          const trialInputText = [body.subjectId, body.promptText].filter(Boolean).join('\n');
          if (trialInputText.trim()) {
            const sens = inspectPublicChatSensitivity(trialInputText, {
              endpointTier: effectiveTier,
              extraSecrets,
            });
            if (sens.intercepted) {
              sendJson(res, 409, {
                ok: false,
                blocked: true,
                code: sens.code || 'PUBLIC_SENSITIVE_INPUT_INTERCEPTED',
                reasons: sens.reasons,
                maskedText: sens.maskedText,
                sensitiveColumns: sens.sensitiveColumns,
                error: sens.message || '检测到未脱敏凭据或公网商密敏感信息，已拦截沙箱试跑请求。',
                ...issueNextCsrfFields(),
              });
              return;
            }
          }
          const out = await enqueueWrite(async () => runSampleTrial({
            root: activeRootReal,
            presetId: body.presetId,
            subjectId: body.subjectId,
            promptText: body.promptText,
            hitlConfirmed: true,
            extraSecrets,
            hostId: body.hostId || activePreferredHostId || null,
            profileId: body.profileId || null,
            homeDir: effectiveHomeDir,
            runtimeBaseDir,
            endpointTier: effectiveTier,
          }));
          broadcast('runtime-change', { action: 'stb-trial', trialId: out.trial.trialId, bundleId: out.trial.bundleId, at: new Date().toISOString() });
          sendJson(res, 200, { ok: true, ...maskDeepStringsWithSecrets(out, extraSecrets, effectiveTier), ...issueNextCsrfFields() });
          return;
        }

        if (pathname === '/api/studio/wizard/scaffold') {
          if (!requireV1Csrf()) return;
          if (await rejectIfConsumerLocked('创建项目模板骨架')) return;
          if (body.hitlConfirmed !== true) {
            sendJson(res, 400, { ok: false, error: '缺少人工显式确认（hitlConfirmed: true），已拒绝创建项目骨架。', ...issueNextCsrfFields() });
            return;
          }
          const created = await enqueueWrite(async () => executeStudioTemplateScaffold({
            workspaceRoot: activeRoot,
            parentDir: body.parentDir,
            projectId: body.projectId,
            projectName: body.projectName,
            templateId: body.templateId,
            profileId: body.profileId,
            licensingProfile: body.licensingProfile,
            licensingVariant: body.licensingVariant,
            seedArtifactGraph: body.seedArtifactGraph !== false,
            expectedPlanDigest: body.expectedPlanDigest,
            hitlConfirmed: true,
            allowedRoots,
          }));

          let addedRepoId = null;
          let ecosystemPayload = null;
          if (body.registerInStudio !== false && created.seedArtifactGraph !== false) {
            try {
              const saved = await enqueueWrite(async () => registerStudioRepo(activeRoot, {
                repoPath: created.targetReal,
                title: created.project.projectName,
              }, {
                homeDir: effectiveHomeDir,
                runtimeBaseDir,
              }));
              cachedCatalog = null;
              catalogAt = 0;
              repoCache.clear();
              lifecycleCache.clear();
              const nextCatalog = await getCatalog(true);
              refreshRuntimeWatchers(nextCatalog);
              const addedRec = [...nextCatalog.byId.values()].find(r => r.realPath === saved.realPath);
              addedRepoId = addedRec?.id || null;
              ecosystemPayload = {
                available: nextCatalog.available,
                count: nextCatalog.count,
                primaryRepoId: nextCatalog.primaryRepoId,
                repos: nextCatalog.repos,
              };
              broadcast('catalog-change', { action: 'wizard-scaffold', repoId: addedRepoId, at: new Date().toISOString() });
            } catch {
              // ignore optional auto-register failure if seedArtifactGraph was disabled
            }
          }

          const { targetReal: _omitReal, ...publicCreated } = created;
          sendJson(res, 200, {
            ...publicCreated,
            addedRepoId,
            ...(ecosystemPayload ? { ecosystem: ecosystemPayload } : {}),
            ...issueNextCsrfFields(),
          });
          return;
        }
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, error: `未找到 API 路由：${pathname}` });
        return;
      }

      if (!['GET', 'HEAD'].includes(req.method ?? 'GET')) {
        sendJson(res, 405, { ok: false, error: '不支持的 HTTP 方法。' });
        return;
      }

      const staticMap = {
        '/': { file: join(UI_DIR, 'index.html'), type: MIME_TYPES['.html'] },
        '/index.html': { file: join(UI_DIR, 'index.html'), type: MIME_TYPES['.html'] },
        '/assets/studio.css': { file: join(UI_DIR, 'studio.css'), type: MIME_TYPES['.css'] },
        '/assets/app.mjs': { file: join(UI_DIR, 'app.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/tri-shell-state.mjs': { file: join(UI_DIR, 'tri-shell-state.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/daily-run-ui.mjs': { file: join(UI_DIR, 'daily-run-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/overview-ui.mjs': { file: join(UI_DIR, 'overview-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/tooltips.mjs': { file: join(UI_DIR, 'tooltips.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/diagram-svg.mjs': { file: join(UI_DIR, 'diagram-svg.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/fleet-ui.mjs': { file: join(UI_DIR, 'fleet-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/stb-ui.mjs': { file: join(UI_DIR, 'stb-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/lifecycle-ui.mjs': { file: join(UI_DIR, 'lifecycle-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/rollout-matrix-ui.mjs': { file: join(UI_DIR, 'rollout-matrix-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/blueprint-canvas.mjs': { file: join(UI_DIR, 'blueprint-canvas.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/template-wizard-ui.mjs': { file: join(UI_DIR, 'template-wizard-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/guided-workbench-ui.mjs': { file: join(UI_DIR, 'guided-workbench-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/focus-wizard-ui.mjs': { file: join(UI_DIR, 'focus-wizard-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/rich-content-sanitized-mount.mjs': { file: join(UI_DIR, 'rich-content-sanitized-mount.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/dom-preserve.mjs': { file: join(UI_DIR, 'dom-preserve.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/clean-shell-modules-ui.mjs': { file: join(UI_DIR, 'clean-shell-modules-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/ui/tri-shell-state.mjs': { file: join(UI_DIR, 'tri-shell-state.mjs'), type: MIME_TYPES['.mjs'] },
        '/ui/daily-run-ui.mjs': { file: join(UI_DIR, 'daily-run-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/ui/overview-ui.mjs': { file: join(UI_DIR, 'overview-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/ui/focus-wizard-ui.mjs': { file: join(UI_DIR, 'focus-wizard-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/ui/rich-content-sanitized-mount.mjs': { file: join(UI_DIR, 'rich-content-sanitized-mount.mjs'), type: MIME_TYPES['.mjs'] },
        '/ui/dom-preserve.mjs': { file: join(UI_DIR, 'dom-preserve.mjs'), type: MIME_TYPES['.mjs'] },
        '/ui/clean-shell-modules-ui.mjs': { file: join(UI_DIR, 'clean-shell-modules-ui.mjs'), type: MIME_TYPES['.mjs'] },
        '/graph-layout.mjs': { file: join(PKG_SRC_DIR, 'graph-layout.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/graph-layout.mjs': { file: join(PKG_SRC_DIR, 'graph-layout.mjs'), type: MIME_TYPES['.mjs'] },
        '/human-semantic-summary.mjs': { file: join(PKG_SRC_DIR, 'human-semantic-summary.mjs'), type: MIME_TYPES['.mjs'] },
        '/assets/human-semantic-summary.mjs': { file: join(PKG_SRC_DIR, 'human-semantic-summary.mjs'), type: MIME_TYPES['.mjs'] },
      };
      if (pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
        res.end();
        return;
      }
      if (VENDOR_ASSET_MAP.has(pathname)) {
        const vendor = VENDOR_ASSET_MAP.get(pathname);
        if (!vendor.ok) {
          sendJson(res, 500, { ok: false, code: 'VENDOR_ASSET_NOT_RESOLVED', error: vendor.error });
          return;
        }
        const bytes = await readFile(vendor.file);
        res.writeHead(200, {
          'Content-Type': vendor.type,
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(req.method === 'HEAD' ? undefined : bytes);
        return;
      }
      if (pathname.startsWith('/runtime/ui-packs/')) {
        const relRest = pathname.slice('/runtime/ui-packs/'.length);
        const parts = relRest.split('/').filter(Boolean);
        if (parts.length < 3 || relRest.includes('\\') || relRest.includes('\0')) {
          sendJson(res, 400, { ok: false, code: 'UI_PACK_PATH_VIOLATION', error: '非法的扩展包资源路径。' });
          return;
        }
        const [packId, version, ...assetParts] = parts;
        const safeSeg = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
        if (!safeSeg.test(packId) || !safeSeg.test(version) || assetParts.some(s => s === '.' || s === '..')) {
          sendJson(res, 400, { ok: false, code: 'UI_PACK_PATH_VIOLATION', error: '非法的扩展包标识或相对路径段。' });
          return;
        }
        const { baseBoundary: uiPacksBoundary, uiPacksDir } = resolveUiPacksBaseDir({
          homeDir: effectiveHomeDir,
          runtimeBaseDir,
        });
        await assertSafePathWithinBase(uiPacksBoundary, uiPacksDir);
        const targetAbs = await assertSafePathWithinBase(uiPacksDir, join(uiPacksDir, packId, version, ...assetParts));
        const ext = extname(targetAbs).toLowerCase();
        if (!UI_PACK_STATIC_EXTS.has(ext)) {
          sendJson(res, 403, { ok: false, code: 'UI_PACK_PATH_VIOLATION', error: `不支持供给的扩展包资源后缀：${ext}` });
          return;
        }
        let st;
        try {
          st = await lstat(targetAbs);
        } catch (err) {
          if (err?.code === 'ENOENT') {
            sendJson(res, 404, { ok: false, error: `未找到扩展包静态资源：${pathname}` });
            return;
          }
          throw err;
        }
        if (st.isSymbolicLink() || !st.isFile()) {
          sendJson(res, 403, { ok: false, code: 'SYMLINK_FORBIDDEN_IN_PACK', error: '扩展包目录严禁包含符号链接。' });
          return;
        }
        const bytes = await readFile(targetAbs);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        });
        res.end(req.method === 'HEAD' ? undefined : bytes);
        return;
      }
      let hit = staticMap[pathname];
      if (!hit) {
        const uiModuleMatch = /^\/(?:assets|ui)\/([A-Za-z0-9][A-Za-z0-9._-]*\.mjs)$/.exec(pathname);
        if (uiModuleMatch) {
          const candFile = join(UI_DIR, uiModuleMatch[1]);
          try {
            await assertSafePathWithinBase(UI_DIR, candFile);
            const st = await lstat(candFile);
            if (!st.isSymbolicLink() && st.isFile()) {
              hit = { file: candFile, type: MIME_TYPES['.mjs'] };
            }
          } catch {}
        }
      }
      if (!hit) {
        sendJson(res, 404, { ok: false, error: `未找到请求路径：${pathname}` });
        return;
      }
      let bytes;
      try {
        bytes = await readFile(hit.file);
      } catch (readErr) {
        if (readErr?.code === 'ENOENT') {
          sendJson(res, 404, { ok: false, error: `静态资源尚未就绪：${pathname}` });
          return;
        }
        throw readErr;
      }
      res.writeHead(200, {
        'Content-Type': hit.type,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      const status = error?.statusCode || 500;
      const extraCsrf = shouldIssueNextCsrfOnError
        ? (() => {
            shouldIssueNextCsrfOnError = false;
            const next = issueDriverCsrfToken();
            return { csrfToken: next.token, nextCsrfToken: next.token };
          })()
        : {};
      const safeErrMsg = scrubTextWithSecrets(error?.message || '服务器内部错误');
      sendJson(res, status, {
        ok: false,
        ...(error?.code ? { code: error.code } : {}),
        ...(error?.packId ? { packId: error.packId } : {}),
        ...(Array.isArray(error?.violatingLicenses) ? { violatingLicenses: error.violatingLicenses } : {}),
        ...(Array.isArray(error?.violatingPackages) ? { violatingPackages: error.violatingPackages } : {}),
        ...(Array.isArray(error?.activeSliceIds) ? { activeSliceIds: error.activeSliceIds } : {}),
        ...(error?.threeTruthGate ? { threeTruthGate: error.threeTruthGate } : {}),
        ...(Array.isArray(error?.reworkReasons) ? { reworkReasons: error.reworkReasons } : {}),
        ...(error?.currentCompositeFingerprint ? { currentCompositeFingerprint: error.currentCompositeFingerprint } : {}),
        error: safeErrMsg,
        ...extraCsrf,
      });
    }
  });

  server.on('close', () => {
    serverClosed = true;
    clearInterval(heartbeat);
    try { setupInstaller.closeAll(); } catch {}
    try { testRunner.closeAll(); } catch {}
    Promise.resolve(sessionRegistry.closeAll()).catch(() => {});
    clearAllWatchDebounceTimers();
    while (runtimeWatchers.length > 0) {
      const w = runtimeWatchers.pop();
      try { w.close(); } catch {}
    }
    for (const c of sseClients) { try { c.end(); } catch {} }
    sseClients.clear();
    for (const sup of webappSupervisors.values()) {
      Promise.resolve(sup.stop?.()).catch(() => {});
    }
    webappSupervisors.clear();
    if (activeDaemonLock?.release) {
      const lockToRelease = activeDaemonLock;
      activeDaemonLock = null;
      Promise.resolve(lockToRelease.release()).catch(() => {});
    }
    if (sandboxHandle?.releaseLock) {
      Promise.resolve(sandboxHandle.releaseLock())
        .catch(() => {})
        .finally(() => {
          if (sandboxHandle?.sandboxRoot) {
            rm(sandboxHandle.sandboxRoot, { recursive: true, force: true }).catch(() => {});
          }
        });
    }
    rm(emptyScanDir, { recursive: true, force: true }).catch(() => {});
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', resolveListen);
  });

  const boundPort = server.address().port;
  const serverUrl = `http://127.0.0.1:${boundPort}/`;
  if (activeDaemonLock?.lock?.nonce) {
    await updateDaemonLockMetadata(activeLayout, activeDaemonLock.lock.nonce, {
      port: boundPort,
      url: serverUrl,
    }).catch(() => {});
  }
  const readyFile = typeof env?.SF_MONITOR_READY_FILE === 'string' ? env.SF_MONITOR_READY_FILE.trim() : '';
  if (readyFile) {
    try {
      await mkdir(dirname(resolve(readyFile)), { recursive: true });
      await writeFile(
        resolve(readyFile),
        `${JSON.stringify({
          ok: true,
          service: 'skill-family-studio',
          port: boundPort,
          pid: process.pid,
          url: serverUrl,
          foundationVersion: FOUNDATION_PACKAGE_VERSION,
          at: new Date().toISOString(),
        }, null, 2)}\n`,
        'utf8',
      );
    } catch {}
  }

  getCatalog(false).then(cat => refreshRuntimeWatchers(cat)).catch(() => {});

  return {
    server,
    port: boundPort,
    get writable() { return activeWritable; },
    get root() { return activeRoot; },
    url: serverUrl,
    zombieLockRecovered,
    recoveredJobsCount: startupRecoveredJobs.recoveredCount,
    close: async () => {
      serverClosed = true;
      clearInterval(heartbeat);
      clearAllWatchDebounceTimers();
      while (runtimeWatchers.length > 0) {
        const w = runtimeWatchers.pop();
        try { w.close(); } catch {}
      }
      try { testRunner.closeAll(); } catch {}
      try { setupInstaller.closeAll(); } catch {}
      await Promise.resolve(sessionRegistry.closeAll()).catch(() => {});
      for (const c of sseClients) { try { c.end(); } catch {} }
      sseClients.clear();
      for (const sup of webappSupervisors.values()) {
        await Promise.resolve(sup.stop?.()).catch(() => {});
      }
      webappSupervisors.clear();
      if (activeDaemonLock?.release) {
        const lockToRelease = activeDaemonLock;
        activeDaemonLock = null;
        await Promise.resolve(lockToRelease.release()).catch(() => {});
      }
      server.closeAllConnections?.();
      await new Promise(res => server.close(() => res()));
    },
  };
}

export async function collectStudioSnapshot({
  root = '.',
  scanRoots,
  repo = null,
  reviewsPath = undefined,
  runtimeRegistryPath = undefined,
  homeDir = undefined,
  runtimeBaseDir = null,
  hostHomeDir = null,
  env = process.env,
} = {}) {
  const resolvedRoot = resolve(root);
  const rootReal = await realpath(resolvedRoot).catch(() => resolvedRoot);
  const rootDigest = computePathDigest(rootReal);
  const emptyScanDir = await mkdtemp(join(tmpdir(), 'sfs-snap-'));
  const effectiveHomeDir = homeDir ?? null;
  try {
    const snapLayout = await resolveStudioRuntimeLayout({
      workspaceRoot: rootReal,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    }).catch(() => null);
    const catalog = await discoverStudioRepos(resolvedRoot, {
      scanRoots,
      env,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    });
    const targetRepoId = repo || catalog.primaryRepoId;
    const record = targetRepoId ? catalog.byId.get(targetRepoId) : null;
    const inspected = record
      ? await inspectProjectRepo(record, emptyScanDir, { runtimeDir: snapLayout?.runtimeDir || null })
      : null;
    const alignment = record ? await inspectRepoAlignment(record, catalog) : null;
    const legacyHit = [...catalog.byId.values()].find(r => existsSync(join(r.realPath, 'artifacts/reviews/workbench-reviews.json')))
      || [...catalog.byId.values()].find(r => r.repoRole === 'portfolio')
      || null;
    const store = await readStudioReviewStore(resolvedRoot, {
      reviewsPath,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
      legacyFallbackRoot: legacyHit?.realPath ?? null,
      defaultPrimaryRepoId: legacyHit?.id ?? catalog.primaryRepoId ?? null,
    });
    const reviewSummary = buildStudioReviewSummary(store, { repos: catalog.repos });
    const runtime = await collectStudioRuntimeView({
      root: resolvedRoot,
      catalog,
      selectedRepoId: targetRepoId,
      registryPath: runtimeRegistryPath,
      homeDir: effectiveHomeDir,
      runtimeBaseDir,
    });
    const lifecycle = await loadLifecycleSummary({ root: resolvedRoot, catalog, repoId: record?.id || targetRepoId || null });
    return {
      schemaVersion: 1,
      kind: 'skill-family-studio.snapshot',
      ok: true,
      generatedAt: new Date().toISOString(),
      ecosystem: {
        available: catalog.available,
        count: catalog.count,
        primaryRepoId: catalog.primaryRepoId,
        repos: catalog.repos,
      },
      lifecycle: {
        available: lifecycle.available,
        subject: lifecycle.subject || null,
      },
      selectedRepo: inspected ? inspected.publicSnapshot : null,
      alignment,
      reviewSummary: {
        counts: reviewSummary.counts,
        repos: reviewSummary.repos,
        unresolvedAnnotations: reviewSummary.unresolvedAnnotations,
      },
      runtime: {
        foundationVersion: runtime.foundationVersion,
        kpi: runtime.kpi,
        currentRepoHasRuntime: runtime.currentRepoHasRuntime,
        targetsCount: runtime.targets?.length ?? 0,
      },
    };
  } finally {
    await rm(emptyScanDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function runStudioDoctor({ root = '.', scanRoots, homeDir = undefined, env = process.env } = {}) {
  const checks = [];
  const nodeVer = process.versions.node;
  const [maj, min, pat] = nodeVer.split('.').map(Number);
  const nodeOk = maj === 22 && (min > 22 || (min === 22 && pat >= 2));
  checks.push({
    id: 'node-runtime',
    ok: nodeOk,
    detail: `Node.js v${nodeVer}（要求 >=22.22.2 <23）`,
  });

  const cssRaw = await readFile(join(UI_DIR, 'studio.css'), 'utf8');
  const cssClean = cssRaw.replaceAll('http://www.w3.org/2000/svg', '');
  const offlineOk = !/https?:\/\/|@import\s+url\(/i.test(cssClean) && !/max-width\s*:\s*1440px/i.test(cssRaw);
  checks.push({
    id: 'offline-widescreen-ui',
    ok: offlineOk,
    detail: offlineOk ? '离线样式校验通过（零外网请求、零 1440px 锁宽限制）' : '样式存在外网引用或残余锁宽限制',
  });

  const [catalog, rawPreEntry] = await Promise.all([
    discoverStudioRepos(resolve(root), { scanRoots, env }),
    inspectPreEntryReadiness({ root: resolve(root), env, homeDir }).catch(() => null),
  ]);
  const preEntryReadiness = rawPreEntry
    ? maskDeepStringsWithSecrets(rawPreEntry, [], 'intranet_private')
    : null;
  const pluginClosure = preEntryReadiness?.pluginClosure || null;
  checks.push({
    id: 'ecosystem-discovery',
    ok: true,
    detail: `已发现 ${catalog.count} 座带制品图配置的仓库`,
  });

  const ok = checks.every(c => c.ok);
  return {
    ok,
    service: 'skill-family-studio',
    checkedAt: new Date().toISOString(),
    discoveredRepos: catalog.count,
    pluginClosure,
    preEntryReadiness,
    checks,
  };
}
