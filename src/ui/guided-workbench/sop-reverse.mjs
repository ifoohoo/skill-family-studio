// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t } from '../../i18n.mjs';
/**
 * 入口 ①（对话 / SOP 逆推）文档扫描排序、状态初始化与表单/预演卡片装配。
 */

import { describeDocumentIdentity } from '../../human-semantic-summary.mjs';
import { createDomHelpers, formatRepoMdOptions, scoreSopCandidateFile } from './shared.mjs';
import { renderSopReverseFormCard } from './sop-reverse-form.mjs';
import { renderSopReversePreviewCard } from './sop-reverse-preview.mjs';

export function renderSopReverseView(doc, state, opts) {
  const { mk } = createDomHelpers(doc);
  const { snap, treeEntries = [] } = opts;

  const scannedFiles = [];
  const seenFilePaths = new Set();
  const isUninitializedRawDir = !snap?.hasConfig && !snap?.hasArtifacts;
  const normalizeRawKindLabel = (rawKind, ext) => {
    const k = String(rawKind || '').trim();
    if (isUninitializedRawDir && (k === t('requirements.spec_doc') || k === t('requirements.note_doc') || !k)) {
      return ['md', 'markdown', 'txt'].includes(ext) ? t('requirements.local_doc') : t('requirements.text_ui_4425');
    }
    return k || t('requirements.local_doc');
  };
  for (const entry of Array.isArray(treeEntries) ? treeEntries : []) {
    const rel = String(entry?.relPath || entry?.path || '').trim();
    if (!rel || entry?.type === 'dir' || entry?.isDir || seenFilePaths.has(rel)) continue;
    seenFilePaths.add(rel);
    const baseName = entry?.name || rel.split('/').pop() || rel;
    const ext = (rel.includes('.') ? rel.split('.').pop() : '').toLowerCase();
    const ident = describeDocumentIdentity(rel, entry?.title || '');
    const displayTitle = String(entry?.displayTitle || entry?.title || ident?.title || baseName).trim() || baseName;
    const kindLabel = normalizeRawKindLabel(entry?.kindLabel || ident?.kindLabel, ext);
    scannedFiles.push({
      path: rel,
      name: baseName,
      displayTitle,
      kindLabel,
      sizeBytes: Number(entry?.sizeBytes || entry?.size || 0) || 0,
      ext,
    });
  }
  for (const mdPath of formatRepoMdOptions(snap)) {
    if (!mdPath || seenFilePaths.has(mdPath)) continue;
    seenFilePaths.add(mdPath);
    const baseName = mdPath.split('/').pop() || mdPath;
    const ext = (mdPath.includes('.') ? mdPath.split('.').pop() : '').toLowerCase();
    const ident = describeDocumentIdentity(mdPath, '');
    scannedFiles.push({
      path: mdPath,
      name: baseName,
      displayTitle: ident?.title || baseName.replace(/\.[^.]+$/, ''),
      kindLabel: normalizeRawKindLabel(ident?.kindLabel || t('requirements.note_doc'), ext),
      sizeBytes: 0,
      ext,
    });
  }

  scannedFiles.sort((a, b) => (
    (isUninitializedRawDir ? 0 : (scoreSopCandidateFile(a) - scoreSopCandidateFile(b)))
    || a.path.localeCompare(b.path, 'zh-CN', { numeric: true })
  ));

  if (!state.wbSopInputMode) {
    state.wbSopInputMode = scannedFiles.length > 0 ? 'repo_file' : 'paste';
  }
  if (state.wbSopRawMarkdown === undefined) {
    state.wbSopRawMarkdown = t('requirements.sop_reverse_default_example_markdown');
  }
  const recommendedFiles = scannedFiles.filter(f => scoreSopCandidateFile(f) <= 35);
  const recommendedPaths = (recommendedFiles.length > 0 ? recommendedFiles : scannedFiles.slice(0, 3))
    .slice(0, 6)
    .map(f => f.path);
  state.wbSopRecommendedPaths = recommendedPaths;

  if (!Array.isArray(state.wbSopSelectedPaths)) {
    // P2-1: 取消首次展开盲目默认勾选，仅在调用方显式指定 wbSopInputPath 时预选
    const explicitPath = state.wbSopInputPath && seenFilePaths.has(state.wbSopInputPath)
      ? state.wbSopInputPath
      : '';
    state.wbSopSelectedPaths = explicitPath ? [explicitPath] : [];
  } else {
    state.wbSopSelectedPaths = state.wbSopSelectedPaths.filter(p => seenFilePaths.has(p));
  }
  state.wbSopInputPath = state.wbSopSelectedPaths[0] || '';

  const deriveAutoIdSuffix = () => {
    const baseName = (state.wbSopSelectedPaths[0] || 'DOC').split('/').pop().replace(/\.[^.]+$/, '');
    const asciiSlug = baseName.replace(/[^A-Za-z0-9]+/g, '').toUpperCase().slice(0, 8);
    return asciiSlug || '001';
  };
  if (!state.wbSopCandidateId) state.wbSopCandidateId = `ORIG-CAND-${deriveAutoIdSuffix()}`;
  if (!state.wbSopReqId) state.wbSopReqId = `REQ-CAND-${deriveAutoIdSuffix()}`;

  const selectedFileEntry = scannedFiles.find(f => f.path === state.wbSopInputPath) || null;
  const selectedDocDisplayTitle = selectedFileEntry?.displayTitle || '';
  const formCollapsed = Boolean(state.wbSopPreview && state.wbSopFormCollapsed !== false);

  const wrap = mk('div', null, 'st-wb-section-stack st-sop-wrap');

  if (!formCollapsed) {
    wrap.append(renderSopReverseFormCard(doc, state, opts, { scannedFiles }));
  } else if (state.wbSopError) {
    wrap.append(mk('div', state.wbSopError, 'st-wb-inline-error'));
  }

  if (state.wbSopPreview && formCollapsed) {
    wrap.append(renderSopReversePreviewCard(doc, state, opts, { scannedFiles, selectedDocDisplayTitle }));
  }

  return wrap;
}
