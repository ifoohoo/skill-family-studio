// @requirement REQ-STUDIO-033
// @design design-studio-ui-architecture
// @spec SPEC-STUDIO-UI-UX-CLOSED-LOOP-PHASE1B-20261223
// 设计真源 4 个标记块解析与 viewportTier 断点动态派生。

import { VISUAL_SIGNOFF_STATES } from '../../../../../scripts/visual-signoff-states.mjs';
import {
  CAPACITY_ALLOWED_FIELDS,
  CAPACITY_REQUIRED_FIELDS,
  CAPACITY_VIEWPORT_TIERS,
  EXEMPTION_REQUIRED_FIELDS,
  PIXEL_LITERAL_RE,
  PROBE_STATUSES,
  PROBE_TIER_EXECUTOR_MAP,
  digestCanonical,
  isNonEmptyString,
  isPlainObject,
} from './shared.mjs';

const VISUAL_STATE_SET = new Set(VISUAL_SIGNOFF_STATES);

// ---------------------------------------------------------------------------
// 1. 设计真源标记块解析
// ---------------------------------------------------------------------------

export function extractUiArchitectureBlock(sourceText, blockName) {
  const source = String(sourceText || '');
  const startToken = `<!-- ui-architecture:${blockName}:start -->`;
  const endToken = `<!-- ui-architecture:${blockName}:end -->`;
  const start = source.indexOf(startToken);
  if (start === -1) throw new Error(`设计真源缺少标记块 ${blockName} 起始标记。`);
  const afterStart = start + startToken.length;
  const end = source.indexOf(endToken, afterStart);
  if (end === -1) throw new Error(`设计真源缺少标记块 ${blockName} 结束标记。`);
  return source.slice(afterStart, end).trim();
}

function extractBlockJson(block, blockName) {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(block);
  const raw = (fenced ? fenced[1] : block).trim();
  if (!raw) throw new Error(`标记块 ${blockName} 为空，必须是合法 JSON。`);
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`标记块 ${blockName} 不是合法 JSON：${error.message}`);
  }
}

function stripCodeTicks(value) {
  return String(value || '').trim().replace(/^`+|`+$/g, '').trim();
}

export function parseEntropyVariantRegistry(sourceText) {
  const block = extractUiArchitectureBlock(sourceText, 'entropy-variant-registry');
  const tableLines = block
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('|') && line.endsWith('|'));
  if (tableLines.length < 3) {
    throw new Error('entropy-variant-registry 必须是包含表头与 12 项变体的 Markdown 表。');
  }
  const rows = [];
  for (const line of tableLines.slice(1)) {
    if (/^\|\s*:?-{2,}/.test(line)) continue;
    const cells = line.slice(1, -1).split('|').map(cell => cell.trim());
    if (cells.length < 4) throw new Error('entropy-variant-registry 存在列数不足的行。');
    const variantKey = stripCodeTicks(cells[0]);
    const parentState = stripCodeTicks(cells[1]);
    const variantCategory = stripCodeTicks(cells[2]);
    const description = cells.slice(3).join(' | ').trim();
    if (!variantKey || !parentState || !variantCategory || !description) {
      throw new Error(`entropy-variant-registry 存在字段不完整的变体行：${line}`);
    }
    if (!/^[a-z0-9][a-z0-9-]*@[a-z0-9][a-z0-9-]*$/.test(variantKey)) {
      throw new Error(`entropy-variant-registry 变体键非法：${variantKey}`);
    }
    if (!variantKey.startsWith(`${parentState}@`)) {
      throw new Error(`entropy-variant-registry 变体键 ${variantKey} 与 parent-state ${parentState} 不一致。`);
    }
    if (!VISUAL_STATE_SET.has(parentState)) {
      throw new Error(`entropy-variant-registry 的 parent-state ${parentState} 不属于 39 态 VISUAL_SIGNOFF_STATES。`);
    }
    rows.push({ variantKey, parentState, variantCategory, description });
  }
  if (rows.length !== 12) {
    throw new Error(`entropy-variant-registry 必须精确包含 12 项变体，实际为 ${rows.length} 项。`);
  }
  const keys = new Set();
  for (const row of rows) {
    if (keys.has(row.variantKey)) throw new Error(`entropy-variant-registry 存在重复变体键：${row.variantKey}`);
    keys.add(row.variantKey);
  }
  return rows;
}

function assertNoForbiddenCapacityKeys(value, trail = '') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoForbiddenCapacityKeys(item, `${trail}[${index}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'overflowPolicy') {
      throw new Error(`ui_capacity_contract 禁止机读字段 overflowPolicy（位置 ${trail}.${key}）。`);
    }
    assertNoForbiddenCapacityKeys(child, `${trail}.${key}`);
  }
}

export function parseUiCapacityContract(sourceText) {
  const entropyVariants = parseEntropyVariantRegistry(sourceText);
  const variantKeySet = new Set(entropyVariants.map(item => item.variantKey));
  const block = extractUiArchitectureBlock(sourceText, 'ui-capacity-contract');
  if (PIXEL_LITERAL_RE.test(block)) {
    const hit = block.match(PIXEL_LITERAL_RE);
    throw new Error(`ui_capacity_contract 禁止像素字面量：${hit?.[0] || ''}`);
  }
  const parsed = extractBlockJson(block, 'ui-capacity-contract');
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('ui_capacity_contract 必须为非空 JSON 数组。');
  }
  assertNoForbiddenCapacityKeys(parsed, 'ui_capacity_contract');
  const regions = new Set();
  for (const item of parsed) {
    if (!isPlainObject(item)) throw new Error('ui_capacity_contract 元素必须为对象。');
    for (const field of CAPACITY_REQUIRED_FIELDS) {
      if (!Object.hasOwn(item, field)) {
        throw new Error(`ui_capacity_contract 元素缺少必填字段 ${field}：${JSON.stringify(item)}`);
      }
    }
    for (const field of Object.keys(item)) {
      if (!CAPACITY_ALLOWED_FIELDS.has(field)) {
        throw new Error(`ui_capacity_contract 元素包含未冻结字段 ${field}。`);
      }
    }
    if (!isNonEmptyString(item.regionId)) throw new Error('ui_capacity_contract.regionId 必须为非空字符串。');
    if (regions.has(item.regionId)) throw new Error(`ui_capacity_contract 存在重复 regionId：${item.regionId}`);
    regions.add(item.regionId);
    if (!isNonEmptyString(item.selector)) throw new Error(`region ${item.regionId} 的 selector 必须为非空字符串。`);
    if (PIXEL_LITERAL_RE.test(item.selector)) throw new Error(`region ${item.regionId} 的 selector 禁止像素字面量。`);
    if (!Array.isArray(item.activeInStates) || item.activeInStates.length === 0) {
      throw new Error(`region ${item.regionId} 的 activeInStates 必须为非空数组。`);
    }
    const stateSeen = new Set();
    for (const state of item.activeInStates) {
      if (!isNonEmptyString(state)) throw new Error(`region ${item.regionId} 的 activeInStates 含非法项。`);
      if (!VISUAL_STATE_SET.has(state) && !variantKeySet.has(state)) {
        throw new Error(`region ${item.regionId} 的 activeInStates 项 ${state} 不属于 39 态或 12 变体。`);
      }
      if (stateSeen.has(state)) throw new Error(`region ${item.regionId} 的 activeInStates 含重复项 ${state}。`);
      stateSeen.add(state);
    }
    if (!CAPACITY_VIEWPORT_TIERS.has(item.viewportTier)) {
      throw new Error(`region ${item.regionId} 的 viewportTier 非法：${item.viewportTier}`);
    }
    if (!isNonEmptyString(item.slotTopology)) throw new Error(`region ${item.regionId} 的 slotTopology 必须为非空字符串。`);
    if (!isNonEmptyString(item.scrollAxis)) throw new Error(`region ${item.regionId} 的 scrollAxis 必须为非空字符串。`);
    if (!Array.isArray(item.richMedia) || item.richMedia.length === 0 || item.richMedia.some(v => !isNonEmptyString(v))) {
      throw new Error(`region ${item.regionId} 的 richMedia 必须为非空字符串数组。`);
    }
    if (!isPlainObject(item.cardinality)) throw new Error(`region ${item.regionId} 的 cardinality 必须为对象。`);
    const { min, max, stressAt } = item.cardinality;
    if (!Number.isInteger(min) || min < 0) throw new Error(`region ${item.regionId} 的 cardinality.min 必须为非负整数。`);
    if (!(max === 'unbounded' || (Number.isInteger(max) && max >= min))) {
      throw new Error(`region ${item.regionId} 的 cardinality.max 必须为 unbounded 或 >= min 的整数。`);
    }
    if (!(typeof stressAt === 'number' && Number.isFinite(stressAt) && stressAt > 0)) {
      throw new Error(`region ${item.regionId} 的 cardinality.stressAt 必须为正数。`);
    }
    if (!isPlainObject(item.textEntropy)) throw new Error(`region ${item.regionId} 的 textEntropy 必须为对象。`);
    for (const [key, value] of Object.entries(item.textEntropy)) {
      if (!(typeof value === 'number' && Number.isFinite(value) && value > 0)) {
        throw new Error(`region ${item.regionId} 的 textEntropy.${key} 必须为正数。`);
      }
    }
    if (!Object.hasOwn(item.textEntropy, 'titleMaxChars') || !Object.hasOwn(item.textEntropy, 'singleMessageMaxChars')) {
      throw new Error(`region ${item.regionId} 的 textEntropy 必须含 titleMaxChars 与 singleMessageMaxChars。`);
    }
  }
  return parsed;
}

export function parseExemptions(sourceText) {
  const block = extractUiArchitectureBlock(sourceText, 'exemptions');
  const parsed = extractBlockJson(block, 'exemptions');
  if (!Array.isArray(parsed)) throw new Error('exemptions 必须为 JSON 数组。');
  const ids = new Set();
  for (const item of parsed) {
    if (!isPlainObject(item)) throw new Error('exemptions 元素必须为对象。');
    for (const field of EXEMPTION_REQUIRED_FIELDS) {
      if (!isNonEmptyString(item[field])) {
        throw new Error(`exemptions 元素缺少必填字段 ${field}：${JSON.stringify(item)}`);
      }
    }
    if (ids.has(item.exemptionId)) throw new Error(`exemptions 存在重复 exemptionId：${item.exemptionId}`);
    ids.add(item.exemptionId);
  }
  return parsed;
}

export function resolveProbeExecutor(tier) {
  const executor = PROBE_TIER_EXECUTOR_MAP[tier];
  if (!executor) throw new Error(`active_probe_rules 的 tier ${tier} 无对应执行器映射。`);
  return executor;
}

export function parseActiveProbeRules(sourceText) {
  const block = extractUiArchitectureBlock(sourceText, 'active-probe-rules');
  const parsed = extractBlockJson(block, 'active-probe-rules');
  if (!Array.isArray(parsed)) throw new Error('active_probe_rules 必须为 JSON 数组。');
  const ruleIds = new Set();
  for (const item of parsed) {
    if (!isPlainObject(item)) throw new Error('active_probe_rules 元素必须为对象。');
    if (!isNonEmptyString(item.ruleId)) throw new Error('active_probe_rules 元素缺少 ruleId。');
    if (!isNonEmptyString(item.tier)) throw new Error(`active_probe_rules ${item.ruleId} 缺少 tier。`);
    if (!PROBE_STATUSES.has(item.status)) throw new Error(`active_probe_rules ${item.ruleId} 的 status 非法：${item.status}`);
    if ((item.status === 'deferred' || item.status === 'retired') && !isNonEmptyString(item.uncoveredReason)) {
      throw new Error(`active_probe_rules ${item.ruleId} 为 ${item.status} 时必须提供 uncoveredReason。`);
    }
    resolveProbeExecutor(item.tier);
    if (ruleIds.has(item.ruleId)) throw new Error(`active_probe_rules 存在重复 ruleId：${item.ruleId}`);
    ruleIds.add(item.ruleId);
  }
  return parsed;
}

export function resolveActiveProbeRulesByExecutor(activeProbeRules) {
  const grouped = { 'dom-scanner': [], axe: [], e2e: [] };
  for (const rule of Array.isArray(activeProbeRules) ? activeProbeRules : []) {
    if (rule?.status !== 'active') continue;
    const executor = resolveProbeExecutor(rule.tier);
    grouped[executor].push(rule.ruleId);
  }
  for (const key of Object.keys(grouped)) grouped[key].sort();
  return grouped;
}

export function computeContractDigests(contract) {
  const c = contract || {};
  return {
    entropyVariantRegistryDigest: digestCanonical(Array.isArray(c.entropyVariantRegistry) ? c.entropyVariantRegistry : []),
    capacityContractDigest: digestCanonical(Array.isArray(c.uiCapacityContract) ? c.uiCapacityContract : []),
    exemptionsDigest: digestCanonical(Array.isArray(c.exemptions) ? c.exemptions : []),
    activeProbeRulesDigest: digestCanonical(Array.isArray(c.activeProbeRules) ? c.activeProbeRules : []),
  };
}

export function parseDesignUiArchitectureContract(sourceText) {
  const entropyVariantRegistry = parseEntropyVariantRegistry(sourceText);
  const uiCapacityContract = parseUiCapacityContract(sourceText);
  const exemptions = parseExemptions(sourceText);
  const activeProbeRules = parseActiveProbeRules(sourceText);
  const contractDigests = computeContractDigests({
    entropyVariantRegistry,
    uiCapacityContract,
    exemptions,
    activeProbeRules,
  });
  return {
    entropyVariantRegistry,
    uiCapacityContract,
    exemptions,
    activeProbeRules,
    contractDigests,
    digests: contractDigests,
    ...contractDigests,
  };
}

// ---------------------------------------------------------------------------
// 2. viewportTier 断点动态派生（从 studio.css @media 派生，禁止硬编码）
// ---------------------------------------------------------------------------

function stripCssComments(css) {
  return String(css || '').replace(/\/\*[\s\S]*?\*\//g, ' ');
}

function parseCssMediaBlocks(cssText) {
  const css = stripCssComments(cssText);
  const blocks = [];
  let cursor = 0;
  while (cursor < css.length) {
    const mediaIdx = css.indexOf('@media', cursor);
    if (mediaIdx === -1) break;
    const braceIdx = css.indexOf('{', mediaIdx);
    if (braceIdx === -1) break;
    const condition = css.slice(mediaIdx + '@media'.length, braceIdx).trim();
    let depth = 1;
    let idx = braceIdx + 1;
    let quote = null;
    while (idx < css.length && depth > 0) {
      const ch = css[idx];
      if (quote) {
        if (ch === '\\') {
          idx += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      idx += 1;
    }
    blocks.push({ condition, body: css.slice(braceIdx + 1, idx - 1) });
    cursor = idx;
  }
  return blocks;
}

function extractMediaWidths(condition) {
  const minMatch = /\(\s*min-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/i.exec(condition);
  const maxMatch = /\(\s*max-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/i.exec(condition);
  return {
    minWidth: minMatch ? Number(minMatch[1]) : null,
    maxWidth: maxMatch ? Number(maxMatch[1]) : null,
  };
}

export function resolveViewportTierBreakpoints(cssText) {
  const blocks = parseCssMediaBlocks(cssText);
  if (blocks.length === 0) {
    throw new Error('studio.css 中未找到任何 @media 断点，无法派生 viewportTier 阈值。');
  }
  const withWidths = blocks.map(block => ({
    ...block,
    ...extractMediaWidths(block.condition),
  }));
  const mobileDockMin = withWidths.find(item =>
    item.minWidth !== null
    && /\.st-mobile-chat-dock\b/.test(item.body)
    && /display\s*:\s*none/.test(item.body));
  const railHideMax = withWidths.find(item =>
    item.maxWidth !== null
    && /\.st-clean-collab-rail\b/.test(item.body)
    && /display\s*:\s*none/.test(item.body));
  let desktopMinWidth = mobileDockMin ? mobileDockMin.minWidth : null;
  if (desktopMinWidth === null && railHideMax) desktopMinWidth = railHideMax.maxWidth + 1;
  if (desktopMinWidth === null) {
    // 回退：寻找成对的 min-width / max-width = min - 1 布局断点对
    const minWidths = withWidths.map(item => item.minWidth).filter(value => value !== null);
    const maxWidths = new Set(withWidths.map(item => item.maxWidth).filter(value => value !== null));
    const paired = minWidths.filter(value => maxWidths.has(value - 1)).sort((a, b) => a - b);
    if (paired.length > 0) desktopMinWidth = paired[0];
  }
  if (desktopMinWidth === null) {
    throw new Error('studio.css 未包含可判定的桌面/窄屏断点，无法派生 viewportTier 阈值。');
  }
  const railMinWidth = railHideMax ? railHideMax.maxWidth + 1 : desktopMinWidth;
  const allWidths = new Set();
  for (const item of withWidths) {
    if (item.minWidth !== null) allWidths.add(item.minWidth);
    if (item.maxWidth !== null) allWidths.add(item.maxWidth);
  }
  return {
    desktopMinWidth,
    railMinWidth,
    narrowMaxWidth: desktopMinWidth - 1,
    railHiddenMaxWidth: railMinWidth - 1,
    mediaBreakpoints: [...allWidths].sort((a, b) => a - b),
  };
}

export function isViewportMatchingTier(viewportWidth, viewportTier, breakpoints) {
  const width = Number(viewportWidth);
  if (!Number.isFinite(width) || width <= 0) return false;
  if (!isPlainObject(breakpoints)) return false;
  if (viewportTier === 'all') return true;
  if (viewportTier === 'desktop-only') {
    return typeof breakpoints.desktopMinWidth === 'number' && width >= breakpoints.desktopMinWidth;
  }
  if (viewportTier === 'desktop-rail-visible') {
    return typeof breakpoints.railMinWidth === 'number' && width >= breakpoints.railMinWidth;
  }
  return false;
}
