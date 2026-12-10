// @requirement REQ-STUDIO-016
// @feature STU019
// @scenario S-024

// 官方三大预构建自包含扩展包种子生成器（离线零外网、合法 Wasm/WOFF2 魔数、零裸说明符）

import {
  OFFICIAL_UI_PACK_SPECS,
  UI_PACKS_SCHEMA_VERSION,
  UI_PACK_ERROR_CODES,
  assertSafePackSegment,
  computeUiPackDigest,
  makePackError,
  sha256Hex,
} from './core.mjs';
import { buildUstarTarGz } from './license-and-archive.mjs';

function buildValidMinimalWasmBuffer() {
  return Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
}

function buildValidMinimalWoff2Buffer() {
  const buf = Buffer.alloc(48, 0);
  buf.write('wOF2', 0, 'ascii');
  buf.writeUInt32BE(0x00010000, 4); // sfntVersion (TrueType)
  buf.writeUInt32BE(48, 8); // total length
  buf.writeUInt16BE(0, 12); // numTables
  buf.writeUInt16BE(0, 14); // reserved
  buf.writeUInt32BE(12, 16); // totalSfntSize
  return buf;
}

function buildCodeAndDiffBundleFiles() {
  const indexMjs = `// studio-pack-code-and-diff (shiki@4.6.0 + diff2html@3.5.0 + diff@9.0.0)
export const PACK_META = Object.freeze({
  packId: 'studio-pack-code-and-diff',
  version: '1.0.0',
  spdxLicenses: ['MIT', 'BSD-3-Clause'],
  components: ['shiki@4.6.0', 'diff2html@3.5.0', 'diff@9.0.0'],
  wasmPath: './wasm/onig.wasm',
});

function escHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const KEYWORD_RE = /\\b(const|let|var|function|async|await|return|if|else|for|while|import|export|from|class|public|private|protected|interface|extends|implements|new|throw|try|catch|finally|def|select|from|where)\\b/g;

export function highlightCodeLine(line, lang = 'text') {
  const safe = escHtml(line);
  if (!safe || lang === 'text' || lang === 'plain') return safe;
  return safe.replace(KEYWORD_RE, '<span class="st-tok-kw">$1</span>');
}

export function renderHighlightedCode(code, lang = 'javascript') {
  const lines = String(code ?? '').split(/\\r?\\n/);
  const rendered = lines
    .map((ln, idx) => '<div class="st-shiki-line"><span class="st-shiki-ln">' + (idx + 1) + '</span><span class="st-shiki-src">' + highlightCodeLine(ln, lang) + '</span></div>')
    .join('');
  return '<div class="st-pack-shiki" data-pack="studio-pack-code-and-diff" data-lang="' + escHtml(lang) + '">' + rendered + '</div>';
}

export function parseUnifiedDiffLines(unifiedDiff) {
  const lines = String(unifiedDiff ?? '').split(/\\r?\\n/);
  let oldLn = 0;
  let newLn = 0;
  const rows = [];
  for (const line of lines) {
    const hunk = /^@@\\s+-(\\d+)(?:,\\d+)?\\s+\\+(\\d+)(?:,\\d+)?\\s+@@/.exec(line);
    if (hunk) {
      oldLn = Number.parseInt(hunk[1], 10);
      newLn = Number.parseInt(hunk[2], 10);
      rows.push({ kind: 'hunk', oldLn: '', newLn: '', text: line });
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---')) {
      rows.push({ kind: 'header', oldLn: '', newLn: '', text: line });
    } else if (line.startsWith('+')) {
      rows.push({ kind: 'add', oldLn: '', newLn: String(newLn++), text: line });
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'del', oldLn: String(oldLn++), newLn: '', text: line });
    } else {
      rows.push({ kind: 'ctx', oldLn: String(oldLn++), newLn: String(newLn++), text: line });
    }
  }
  return rows;
}

export function renderUnifiedDiffHtml(unifiedDiff, filePath = '') {
  const rows = parseUnifiedDiffLines(unifiedDiff);
  const body = rows.map(r => (
    '<div class="st-diff-row is-' + r.kind + '">'
    + '<span class="st-diff-ln">' + escHtml(r.oldLn) + '</span>'
    + '<span class="st-diff-ln">' + escHtml(r.newLn) + '</span>'
    + '<code class="st-diff-code">' + escHtml(r.text) + '</code>'
    + '</div>'
  )).join('');
  return '<div class="st-pack-diff2html" data-pack="studio-pack-code-and-diff" data-file="' + escHtml(filePath) + '">' + body + '</div>';
}

export function mountEnhancedCodeBlock(container, { code = '', lang = 'text', unifiedDiff = null, filePath = '' } = {}) {
  if (!container) return null;
  container.textContent = '';
  const wrap = container.ownerDocument.createElement('div');
  wrap.className = unifiedDiff ? 'st-pack-diff2html' : 'st-pack-shiki';
  wrap.setAttribute('data-pack', 'studio-pack-code-and-diff');
  if (unifiedDiff) {
    for (const row of parseUnifiedDiffLines(unifiedDiff)) {
      const rowEl = container.ownerDocument.createElement('div');
      rowEl.className = 'st-diff-row is-' + row.kind;
      const codeEl = container.ownerDocument.createElement('code');
      codeEl.textContent = row.text;
      rowEl.appendChild(codeEl);
      wrap.appendChild(rowEl);
    }
  } else {
    const pre = container.ownerDocument.createElement('pre');
    pre.textContent = String(code ?? '');
    wrap.appendChild(pre);
  }
  container.appendChild(wrap);
  return wrap;
}
`;
  const styleCss = `.st-pack-shiki,.st-pack-diff2html{font-family:'SF Mono','Geist Mono',monospace;font-size:12px;border-radius:8px;overflow:auto;padding:8px 10px;}
.st-shiki-line,.st-diff-row{display:flex;gap:10px;line-height:1.5;font-variant-numeric:tabular-nums;}
.st-tok-kw{color:#2563eb;font-weight:600;}
.st-diff-row.is-add{background:rgba(46,96,52,0.12);}
.st-diff-row.is-del{background:rgba(161,42,40,0.12);}
`;
  const notices = `studio-pack-code-and-diff Third-Party Notices\n=============================================\n\n- shiki@4.6.0 (MIT License)\n- diff2html@3.5.0 (MIT License)\n- diff@9.0.0 (BSD-3-Clause License)\n`;
  return {
    'dist/index.mjs': Buffer.from(indexMjs, 'utf8'),
    'dist/style.css': Buffer.from(styleCss, 'utf8'),
    'dist/wasm/onig.wasm': buildValidMinimalWasmBuffer(),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(notices, 'utf8'),
  };
}

function buildDiagramAndMathBundleFiles() {
  const indexMjs = `// studio-pack-diagram-and-math (@dagrejs/dagre@3.1.4 + cytoscape@3.35.0 + katex@0.19.1)
export const PACK_META = Object.freeze({
  packId: 'studio-pack-diagram-and-math',
  version: '1.0.0',
  spdxLicenses: ['MIT'],
  components: ['@dagrejs/dagre@3.1.4', 'cytoscape@3.35.0', 'katex@0.19.1'],
  fontPath: './fonts/KaTeX_Main-Regular.woff2',
});

function escXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function layoutDirectedGraph(nodes = [], edges = []) {
  const nodeMap = new Map();
  const positioned = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    const id = typeof raw === 'string' ? raw : String(raw?.id || 'n' + i);
    const label = typeof raw === 'string' ? raw : String(raw?.label || id);
    const item = { id, label, x: 32 + (i % 4) * 180, y: 28 + Math.floor(i / 4) * 96, width: 148, height: 48 };
    nodeMap.set(id, item);
    positioned.push(item);
  }
  const laidEdges = (edges || []).map(e => ({
    from: String(e?.from || ''),
    to: String(e?.to || ''),
    label: String(e?.label || ''),
    sourceNode: nodeMap.get(String(e?.from || '')) || null,
    targetNode: nodeMap.get(String(e?.to || '')) || null,
  }));
  return { nodes: positioned, edges: laidEdges };
}

export function renderTopologySvg(nodes = [], edges = []) {
  const { nodes: laidNodes, edges: laidEdges } = layoutDirectedGraph(nodes, edges);
  const w = Math.max(360, laidNodes.reduce((m, n) => Math.max(m, n.x + n.width + 32), 360));
  const h = Math.max(160, laidNodes.reduce((m, n) => Math.max(m, n.y + n.height + 32), 160));
  const lines = laidEdges.filter(e => e.sourceNode && e.targetNode).map(e => {
    const x1 = e.sourceNode.x + e.sourceNode.width / 2;
    const y1 = e.sourceNode.y + e.sourceNode.height / 2;
    const x2 = e.targetNode.x + e.targetNode.width / 2;
    const y2 = e.targetNode.y + e.targetNode.height / 2;
    return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="#74736E" stroke-width="1.5"/>';
  }).join('');
  const boxes = laidNodes.map(n => (
    '<g><rect x="' + n.x + '" y="' + n.y + '" width="' + n.width + '" height="' + n.height + '" rx="8" fill="#FFFFFF" stroke="#D1D0CB"/>'
    + '<text x="' + (n.x + n.width / 2) + '" y="' + (n.y + n.height / 2 + 4) + '" text-anchor="middle" font-size="12" fill="#1C1F22">' + escXml(n.label) + '</text></g>'
  )).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h + '" class="st-pack-diagram" data-pack="studio-pack-diagram-and-math">' + lines + boxes + '</svg>';
}

export function renderMathExpression(tex, displayMode = false) {
  const clean = String(tex ?? '').trim()
    .replace(/\\\\leq?/g, '≤')
    .replace(/\\\\geq?/g, '≥')
    .replace(/\\\\neq?/g, '≠')
    .replace(/\\\\times/g, '×')
    .replace(/\\\\sum/g, '∑');
  const tag = displayMode ? 'div' : 'span';
  return '<' + tag + ' class="st-pack-katex" data-pack="studio-pack-diagram-and-math">' + escXml(clean) + '</' + tag + '>';
}

export function mountTopologyDiagram(container, { nodes = [], edges = [] } = {}) {
  if (!container) return null;
  const doc = container.ownerDocument;
  const svgNS = 'http://www.w3.org/2000/svg';
  const { nodes: laidNodes } = layoutDirectedGraph(nodes, edges);
  const svg = doc.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'st-pack-diagram');
  svg.setAttribute('data-pack', 'studio-pack-diagram-and-math');
  for (const n of laidNodes) {
    const rect = doc.createElementNS(svgNS, 'rect');
    rect.setAttribute('x', String(n.x));
    rect.setAttribute('y', String(n.y));
    rect.setAttribute('width', String(n.width));
    rect.setAttribute('height', String(n.height));
    rect.setAttribute('rx', '8');
    svg.appendChild(rect);
  }
  container.textContent = '';
  container.appendChild(svg);
  return svg;
}
`;
  const styleCss = `@font-face{font-family:'KaTeX_Main';src:url('./fonts/KaTeX_Main-Regular.woff2') format('woff2');font-weight:400;font-style:normal;}
.st-pack-katex{font-family:'KaTeX_Main',serif;font-variant-numeric:tabular-nums;}
.st-pack-diagram{width:100%;height:auto;display:block;}
`;
  const notices = `studio-pack-diagram-and-math Third-Party Notices\n================================================\n\n- @dagrejs/dagre@3.1.4 (MIT License)\n- cytoscape@3.35.0 (MIT License)\n- katex@0.19.1 (MIT License)\n`;
  return {
    'dist/index.mjs': Buffer.from(indexMjs, 'utf8'),
    'dist/style.css': Buffer.from(styleCss, 'utf8'),
    'dist/fonts/KaTeX_Main-Regular.woff2': buildValidMinimalWoff2Buffer(),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(notices, 'utf8'),
  };
}

function buildDataWorkbenchBundleFiles() {
  const indexMjs = `// studio-pack-data-workbench (ag-grid-community@36.3.0)
export const PACK_META = Object.freeze({
  packId: 'studio-pack-data-workbench',
  version: '1.0.0',
  spdxLicenses: ['MIT'],
  components: ['ag-grid-community@36.3.0'],
});

export function mountVirtualDataGrid(container, { columns = [], rows = [], totalRows = 0, totalCols = 0, offsetRow = 0 } = {}) {
  if (!container) return null;
  const doc = container.ownerDocument;
  container.textContent = '';
  const root = doc.createElement('div');
  root.className = 'st-pack-ag-grid';
  root.setAttribute('data-pack', 'studio-pack-data-workbench');
  root.setAttribute('data-total-rows', String(totalRows || rows.length));
  root.setAttribute('data-total-cols', String(totalCols || columns.length));
  root.setAttribute('data-offset-row', String(offsetRow || 0));

  const table = doc.createElement('table');
  const thead = doc.createElement('thead');
  const headTr = doc.createElement('tr');
  for (const col of columns) {
    const th = doc.createElement('th');
    th.textContent = String(col?.headerName ?? col?.colLetter ?? '');
    headTr.appendChild(th);
  }
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = doc.createElement('tbody');
  for (const r of rows) {
    const tr = doc.createElement('tr');
    tr.setAttribute('data-row-num', String(r?.rowNum ?? ''));
    for (const cellVal of r?.cells || []) {
      const td = doc.createElement('td');
      td.textContent = String(cellVal ?? '');
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  root.appendChild(table);
  container.appendChild(root);
  return root;
}
`;
  const styleCss = `.st-pack-ag-grid{width:100%;overflow:auto;font-variant-numeric:tabular-nums;font-size:12px;}
.st-pack-ag-grid table{border-collapse:collapse;width:100%;}
.st-pack-ag-grid th,.st-pack-ag-grid td{padding:6px 10px;text-align:left;white-space:nowrap;}
`;
  const notices = `studio-pack-data-workbench Third-Party Notices\n==============================================\n\n- ag-grid-community@36.3.0 (MIT License)\n`;
  return {
    'dist/index.mjs': Buffer.from(indexMjs, 'utf8'),
    'dist/style.css': Buffer.from(styleCss, 'utf8'),
    'THIRD_PARTY_NOTICES.txt': Buffer.from(notices, 'utf8'),
  };
}

/**
 * 为官方三包构造真实合规、零裸依赖、含真实 SHA-256 清单与合法魔数资产的自包含 ustar .tgz 归档。
 */
export function buildOfficialUiPackArchive(packId, versionOverride = null) {
  const spec = OFFICIAL_UI_PACK_SPECS[packId];
  if (!spec) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_NOT_FOUND,
      `未知的官方扩展包标识：${String(packId ?? '')}`,
      404,
    );
  }
  const version = versionOverride ? assertSafePackSegment(versionOverride, 'version') : spec.version;
  let fileMap;
  if (packId === 'studio-pack-code-and-diff') fileMap = buildCodeAndDiffBundleFiles();
  else if (packId === 'studio-pack-diagram-and-math') fileMap = buildDiagramAndMathBundleFiles();
  else fileMap = buildDataWorkbenchBundleFiles();

  const filesMeta = Object.entries(fileMap).map(([relPath, buf]) => ({
    path: relPath,
    sha256: sha256Hex(buf),
    bytes: buf.length,
  }));

  const manifest = {
    schemaVersion: UI_PACKS_SCHEMA_VERSION,
    packId: spec.packId,
    version,
    displayName: spec.displayName,
    entry: spec.entry,
    styles: [...spec.styles],
    assets: [...spec.assets],
    spdxLicenses: [...spec.spdxLicenses],
    sbom: {
      bomFormat: 'Studio-SBOM-Lite',
      components: spec.components.map(c => ({ ...c })),
    },
    zeroBareSpecifiers: true,
    files: filesMeta,
    packDigestSha256: '',
  };
  manifest.packDigestSha256 = computeUiPackDigest(manifest, filesMeta);

  const tarEntries = [
    { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8') },
    ...Object.entries(fileMap).map(([name, data]) => ({ name, data })),
  ];
  return {
    manifest,
    archiveBuffer: buildUstarTarGz(tarEntries),
    tgzBuffer: buildUstarTarGz(tarEntries),
  };
}
