// @requirement REQ-STUDIO-039
// @spec SPEC-STUDIO-20261224-2
// JUnit XML 显式文件绑定映射解析（@e2e/@spec/@requirement 对应的 property / testcase file 属性）。

function normalizeRelFilePathLocal(raw) {
  const clean = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.includes('\0') || clean.startsWith('/') || clean.split('/').includes('..')) return null;
  return clean;
}

function decodeXmlEntitiesSinglePass(raw) {
  return String(raw || '').replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|amp|quot|apos);/g, (_m, ent) => {
    if (ent === 'lt') return '<';
    if (ent === 'gt') return '>';
    if (ent === 'amp') return '&';
    if (ent === 'quot') return '"';
    if (ent === 'apos') return "'";
    const cp = ent.startsWith('#x') ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return '';
    if (cp < 0x20 && cp !== 0x09 && cp !== 0x0A && cp !== 0x0D) return '';
    try { return String.fromCodePoint(cp); } catch { return ''; }
  });
}

function extractXmlAttr(attrText, attrName) {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = re.exec(attrText);
  return m ? decodeXmlEntitiesSinglePass(m[1] ?? m[2] ?? '') : '';
}

const EXPLICIT_TARGET_TOKEN_RE = /^(?:E2E|SPEC|REQ|TC|S|US|DEC|DES|FEAT|SCEN|SCN|PRD|ADR|IDEA|VER|CHG)-[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const EXPLICIT_PROP_NAMES = new Set(['e2e_artifact', 'e2e', 'spec', 'requirement', 'target', 'e2e_target', 'test_target']);

function parseExplicitTargetTokens(rawValue) {
  const out = [];
  for (const token of String(rawValue || '').split(/[\s,;]+/)) {
    const id = token.trim().toUpperCase();
    if (!id || !EXPLICIT_TARGET_TOKEN_RE.test(id)) continue;
    out.push(id);
  }
  return out;
}

function extractExplicitTargetsFromProperties(xmlFragment) {
  const out = [];
  if (!xmlFragment) return out;
  const propsRe = /<properties\b(?:[^>"'/]|"[^"]*"|'[^']*')*>([\s\S]*?)<\/properties>/gi;
  let pm;
  while ((pm = propsRe.exec(xmlFragment)) !== null) {
    const inner = pm[1] || '';
    const propRe = /<property\b((?:[^>"'/]|"[^"]*"|'[^']*')*)\/?>/gi;
    let pr;
    while ((pr = propRe.exec(inner)) !== null) {
      const attrs = pr[1] || '';
      const name = extractXmlAttr(attrs, 'name').trim().toLowerCase();
      if (!EXPLICIT_PROP_NAMES.has(name)) continue;
      out.push(...parseExplicitTargetTokens(extractXmlAttr(attrs, 'value')));
    }
  }
  return out;
}

function extractExplicitTargetsFromAttrs(attrs) {
  const out = [];
  for (const name of EXPLICIT_PROP_NAMES) {
    const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
    const m = re.exec(attrs || '');
    if (m) out.push(...parseExplicitTargetTokens(m[1] ?? m[2] ?? ''));
  }
  return out;
}

export function normalizeExplicitFileBindings(raw) {
  const out = {};
  if (!raw) return out;
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const file = normalizeRelFilePathLocal(item.file || item.path || item.testFile);
      if (!file) continue;
      const targets = [
        ...(Array.isArray(item.targets) ? item.targets : [item.target || item.e2e || item.id || '']),
      ].flatMap(v => String(v || '').split(/[\s,;]+/)).map(v => v.trim().toUpperCase()).filter(v => EXPLICIT_TARGET_TOKEN_RE.test(v));
      if (targets.length === 0) continue;
      out[file] = [...new Set([...(out[file] || []), ...targets])].sort((a, b) => a.localeCompare(b));
    }
    return out;
  }
  if (typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const file = normalizeRelFilePathLocal(k);
    if (!file) continue;
    const list = (Array.isArray(v) ? v : [v]).flatMap(item => String(item || '').split(/[\s,;]+/))
      .map(item => item.trim().toUpperCase()).filter(item => EXPLICIT_TARGET_TOKEN_RE.test(item));
    if (list.length === 0) continue;
    out[file] = [...new Set([...(out[file] || []), ...list])].sort((a, b) => a.localeCompare(b));
  }
  return out;
}

export function extractJunitExplicitFileBindings(rawXml) {
  const raw = String(rawXml || '');
  const out = {};
  if (!raw) return out;
  const rootTargets = new Set();
  const suiteStack = [];
  const tokenRe = /<testsuite\b((?:[^>"'/]|"[^"]*"|'[^']*')*)(\/?)>|<\/testsuite\s*>|<testcase\b((?:[^>"'/]|"[^"]*"|'[^']*')*)(?:\/>|>([\s\S]*?)<\/testcase>)|<properties\b(?:[^>"'/]|"[^"]*"|'[^']*')*>([\s\S]*?)<\/properties>/gi;
  const addTargets = (set, ids) => { for (const id of ids) set.add(id); };
  let match;
  while ((match = tokenRe.exec(raw)) !== null) {
    const token = match[0] || '';
    if (/^<\/testsuite\b/i.test(token)) {
      suiteStack.pop();
      continue;
    }
    if (/^<testsuite\b/i.test(token)) {
      if (match[2] !== '/') {
        const attrs = match[1] || '';
        const frame = new Set(extractExplicitTargetsFromAttrs(attrs));
        suiteStack.push(frame);
      }
      continue;
    }
    if (/^<properties\b/i.test(token)) {
      const ids = extractExplicitTargetsFromProperties(token);
      if (ids.length === 0) continue;
      addTargets(suiteStack.length > 0 ? suiteStack[suiteStack.length - 1] : rootTargets, ids);
      continue;
    }
    if (/^<testcase\b/i.test(token)) {
      const attrs = match[3] || '';
      const body = match[4] || '';
      const file = normalizeRelFilePathLocal(extractXmlAttr(attrs, 'file'));
      if (!file) continue;
      const targets = new Set(rootTargets);
      for (const frame of suiteStack) for (const id of frame) targets.add(id);
      for (const id of extractExplicitTargetsFromAttrs(attrs)) targets.add(id);
      for (const id of extractExplicitTargetsFromProperties(body)) targets.add(id);
      if (targets.size === 0) continue;
      out[file] = [...new Set([...(out[file] || []), ...[...targets].sort((a, b) => a.localeCompare(b))])]
        .sort((a, b) => a.localeCompare(b));
    }
  }
  return out;
}

