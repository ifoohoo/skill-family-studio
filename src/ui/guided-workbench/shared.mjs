// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027

import { t } from '../../i18n.mjs';
/**
 * 单窗引导向导共享常量、人类可读文本清洗器与 DOM 辅助函数。
 */

import {
  humanizeCanonicalProfileSpec,
  humanizeCanonicalProfileSpecList,
} from '../../human-semantic-summary.mjs';
import { createStatusBadgeNode } from '../tri-shell-state.mjs';

export function createDomHelpers(doc) {
  const mk = (tag, text, cls) => {
    const node = doc.createElement(tag);
    if (text !== undefined && text !== null) node.textContent = String(text);
    if (cls) node.className = cls;
    return node;
  };
  const badge = (text, tone = 'zinc', extraCls = '') => {
    const node = createStatusBadgeNode(doc, text, tone);
    if (extraCls) node.className += ` ${extraCls}`;
    return node;
  };
  const label = (text, htmlFor) => {
    const l = mk('label', text, 'st-wb-field-label');
    if (htmlFor) l.setAttribute('for', htmlFor);
    return l;
  };
  return { mk, badge, label };
}

export const SLICE_COL_ACTION_MAP = Object.freeze({
  story_req: 'sop_reverse_preview',
  scenario_design: 'artifact_validate',
  impl_skill: 'semantic_triage',
  test_receipt: 'sft_validate_plan',
  review_lock: 'version_lock_refresh',
});

export const SLICE_COL_ORDER = [
  { id: 'story_req', get title() { return t('requirements.story'); } },
  { id: 'scenario_design', get title() { return t('requirements.scenario_design'); } },
  { id: 'impl_skill', get title() { return t('requirements.implementation_skill'); } },
  { id: 'test_receipt', get title() { return t('requirements.test_receipt'); } },
  { id: 'review_lock', get title() { return t('requirements.independent_review_lock'); } },
];
export const ENTRY_TABS = [
  { id: 'sop-reverse', get label() { return t('requirements.dialogue_sop_reverse'); }, get desc() { return t('requirements.paste_explore_dialogue_skill_md_requirement_story_gwt_scenario'); } },
  { id: 'profiles', get label() { return t('requirements.profile'); }, get desc() { return t('requirements.x_2_items_auto_4d_list_apply_project_profile'); } },
  { id: 'remediation', get label() { return t('requirements.remediation_column_ui_4283'); }, get desc() { return t('requirements.column_ai_cells_drawer_execute'); } },
  { id: 'slices', get label() { return t('requirements.module_progress_change_impact'); }, get desc() { return t('requirements.items_requirement_module_status_polish_re_review'); } },
];
export function formatRepoMdOptions(snap) {
  const nodes = snap?.nodes || [];
  const candidates = nodes
    .filter(n => n.path && (n.path.endsWith('.md') || n.path.endsWith('SKILL.md')))
    .map(n => n.path);
  return [...new Set(candidates)].sort();
}

export function humanizeProfileSpec(spec) {
  return humanizeCanonicalProfileSpec(spec);
}

export function humanizeProfileSpecList(specs) {
  return humanizeCanonicalProfileSpecList(specs);
}

const BUILTIN_PACK_PREFIXES = ['skill-family:', 'software-engineering:', 'portfolio-governance:'];

export function isBuiltInProfileSpec(spec) {
  const s = String(spec || '').trim();
  return BUILTIN_PACK_PREFIXES.some(prefix => s.startsWith(prefix));
}

/**
 * D1 唯一默认画像推导函数：保留既有自定义包规格，防止重开抽屉时将纯自定义仓静默重置为 hybrid-skill-web。
 */
export function resolveDefaultProfileSelection({
  declaredSpecs = [],
  declaredCustomPaths = [],
  isUnconfigured = false,
} = {}) {
  const specs = Array.isArray(declaredSpecs) ? declaredSpecs.map(s => String(s || '').trim()).filter(Boolean) : [];
  const customPaths = Array.isArray(declaredCustomPaths) ? declaredCustomPaths.map(s => String(s || '').trim()).filter(Boolean) : [];
  const customSpecs = specs.filter(s => !isBuiltInProfileSpec(s));
  const builtinSpecs = specs.filter(s => isBuiltInProfileSpec(s));

  let kind = isUnconfigured ? 'software-web' : 'hybrid-skill-web';
  if (builtinSpecs.length === 0 && (customSpecs.length > 0 || customPaths.length > 0)) {
    kind = 'custom-only';
  } else if (builtinSpecs.length > 0) {
    const hasSkill = builtinSpecs.some(s => s.startsWith('skill-family:'));
    const hasWeb = builtinSpecs.includes('software-engineering:web');
    if (hasSkill && hasWeb) kind = 'hybrid-skill-web';
    else if (builtinSpecs.includes('skill-family:L1')) kind = 'skill-l1';
    else if (hasSkill) kind = 'skill-l2';
    else if (hasWeb) kind = 'software-web';
    else if (builtinSpecs.includes('software-engineering:cli')) kind = 'software-cli';
    else if (builtinSpecs.some(s => s.startsWith('portfolio-governance'))) kind = 'portfolio-gov';
  }
  return { kind, customSpecs, customPaths };
}

export function stripFrontmatterForPreview(rawText) {
  const normalized = String(rawText ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^(?:[ \t]*\n)*---[ \t]*\n(?:[\s\S]*?\n)?---[ \t]*(?:\n([\s\S]*)|$)/.exec(normalized);
  return (m ? (m[1] || '') : normalized).trim();
}

export function resetWorkbenchScrollTop(doc) {
  const doReset = () => {
    try {
      const mc = doc?.getElementById?.('st-main-canvas');
      if (mc) mc.scrollTop = 0;
      const center = doc?.querySelector?.('[data-testid="dialogue-center-pane"]');
      if (center) center.scrollTop = 0;
      if (doc?.documentElement) doc.documentElement.scrollTop = 0;
      if (doc?.body) doc.body.scrollTop = 0;
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo(0, 0);
      }
    } catch {}
  };
  doReset();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(doReset);
  }
}

const INVALID_PREVIEW_ROLE_RE = /(?:^由(?:同一|当前|系统|模型|脚本|程序|自动|本机|工作台|会话|上下文|主控|子会话)|自导自演|上下文|禁止|严禁|不得|如果|前提锁死|触发动作|操作步骤|验收场景|章节|行数|全文|如下|以下|：|:|；|;|。|\?|？|!|！|\*\*|__|`)/;

export function sanitizeRolePhraseForHumans(rawRole) {
  let text = String(rawRole ?? '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/[（(][^）)]*(?:提取自|原始草稿|L\d+|需结合|未显式)[^）)]*[）)]/g, '')
    .replace(/^[\s「『"“'‘【\[]+|[\s」』"”'’】\]：:；;，,。.]+$/g, '')
    .trim();
  if (!text || /^待(?:确认|补充)(?:执行)?角色/.test(text)) {
    return t('requirements.pending_fill_role');
  }
  const stripped = text.replace(/^(?:作为|由)\s*/, '').replace(/[：:；;，,。.]+$/, '').trim();
  if (
    stripped.length < 2
    || stripped.length > 20
    || INVALID_PREVIEW_ROLE_RE.test(stripped)
    || INVALID_PREVIEW_ROLE_RE.test(text)
  ) {
    return t('requirements.pending_fill_role');
  }
  return stripped;
}

export function isPureLineCountStatLine(text) {
  const s = String(text ?? '').trim();
  return /^(?:来源文档|来源)\s*[:：].*(?:共\s*\d+\s*行|全文\s*[（(]共\s*\d+\s*行|包含\s*\d+\s*个章节)/.test(s)
    || /^全文\s*[（(]共\s*\d+\s*行[）)]/.test(s);
}

export function sanitizePreviewLineForHumans(rawText, { stepCount = null } = {}) {
  let text = String(rawText ?? '').trim();
  if (!text) return '';
  text = text
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/[,，]\s*SHA-256\s*[:：]\s*[0-9a-f]{12,}/gi, '')
    .replace(/\bSHA-256\s*[:：]\s*[0-9a-f]{12,}/gi, '')
    .replace(/\[SRC-\d+[^\]]*\]\s*/gi, '')
    .replace(/\[prohibited\]\s*/gi, '')
    .replace(/^OPEN-CAND-\d+\s*[:：]?\s*/i, '')
    .replace(/\b(?:ORIG-CAND|REQ-CAND|US-CAND|S-CAND)-[A-Za-z0-9_-]+\s*(?:\/|[:：|-])?\s*/gi, '')
    .replace(/[（(]\s*出处\s*[:：]\s*L(\d+)(?:\s*[-~]\s*L?(\d+))?\s*[）)]/gi, (_, a, b) => (b ? t('requirements.a_b_row', { a: a, b: b }) : t('requirements.a_row', { a: a })))
    .replace(/来源\s+SRC-\d+\s*[（(]\s*([^）)]+)\s*[）)]/gi, (_, src) => t('requirements.source_doc_string_src_replace_md_i', { src: String(src).replace(/\.md$/i, '') }))
    .replace(/\bSRC-\d+\b\s*/gi, '')
    .replace(/[（(]\s*[）)]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (/严禁把[^。]*脑补为[^。]*/.test(text)) {
    text = text
      .replace(/[，,；;]?\s*严禁把[^。]*脑补为[^。]*。?/g, t('requirements.confirm_supplement_boundary'))
      .replace(/^[，,；;]+/, '')
      .trim();
  }
  if (stepCount === 0 && /原始草稿主要记录操作步骤/.test(text)) {
    text = text.replace(
      /原始草稿主要记录操作步骤[^）)。]*/g,
      t('requirements.current_doc_action_step_confirm_doc_dialogue_supplement'),
    );
  }
  return text;
}

export function detectSopPreviewStepCount(pv) {
  if (pv?.summary && pv.summary.stepCount !== undefined && pv.summary.stepCount !== null) {
    const n = Number(pv.summary.stepCount);
    if (Number.isFinite(n)) return n;
  }
  const md = String(pv?.requirementMarkdown || '');
  const m = /(\d+)\s*条(?:操作)?步骤/.exec(md);
  if (m) return Number(m[1]);
  return null;
}

export function scoreSopCandidateFile(f) {
  const rel = String(f.path || '').toLowerCase();
  const base = String(f.name || '').toLowerCase();
  const ext = String(f.ext || '').toLowerCase();
  if (base === 'skill.md') return 10;
  if (base === 'readme.md' && !rel.includes('/')) return 15;
  if (base === 'user-guide.md') return 18;
  if (rel.startsWith('artifacts/') && (ext === 'md' || ext === 'markdown')) return 22;
  if (base === 'readme.md') return 25;
  if (['md', 'markdown', 'txt'].includes(ext)) {
    if (/^(?:license|notice|changelog\.md)$/i.test(base)) return 65;
    if (base === 'architecture.md' || rel.endsWith('/architecture.md')) return 52;
    if (rel.startsWith('docs/')) return 32;
    return 28;
  }
  if (['csv', 'tsv', 'xlsx', 'xls'].includes(ext)) return 38;
  if (base.startsWith('.') || base.includes('lock') || base === 'package.json' || base === 'pnpm-workspace.yaml') return 90;
  if (['json', 'yaml', 'yml', 'toml'].includes(ext)) return 80;
  return 75;
}

export function parseStructuredPreviewCards(rawMarkdown, fallbackItems = [], sanitizeOpts = {}) {
  const body = stripFrontmatterForPreview(rawMarkdown);
  if (!body) return fallbackItems;
  const lines = body.split('\n');
  const sections = [];
  let curTitle = '';
  let curBullets = [];
  const flush = () => {
    if (curTitle || curBullets.length > 0) {
      sections.push({
        title: curTitle || t('requirements.item'),
        items: curBullets.filter(Boolean),
      });
    }
    curTitle = '';
    curBullets = [];
  };
  for (const rawLine of lines) {
    const lineText = rawLine.trim();
    if (!lineText || /^---+$/.test(lineText) || /^```/.test(lineText)) continue;
    if (/^#{1,4}\s+/.test(lineText)) {
      flush();
      curTitle = sanitizePreviewLineForHumans(
        lineText
          .replace(/^#{1,4}\s+/, '')
          .replace(/\b(?:ORIG-CAND|REQ-CAND|US-CAND|S-CAND)-[A-Za-z0-9_-]+\s*[:：|-]?\s*/g, '')
          .replace(/Given\s*\/\s*When\s*\/\s*Then|Given-When-Then/gi, t('requirements.text_ui_4294'))
          .trim(),
        sanitizeOpts,
      );
      continue;
    }
    const cleanedRaw = lineText
      .replace(/^[-*•]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\s*Given\s*[:：]/i, t('requirements.items'))
      .replace(/^\s*When\s*[:：]/i, t('requirements.trigger'))
      .replace(/^\s*Then\s*[:：]/i, t('requirements.result'))
      .trim();
    if (!cleanedRaw) continue;
    if (/^(?:id|status|related_features|related_scenarios|parent_requirement|source_file|origin_id|tags|schema_version)\s*:/i.test(cleanedRaw)) continue;
    const cleaned = sanitizePreviewLineForHumans(cleanedRaw, sanitizeOpts);
    if (!cleaned || isPureLineCountStatLine(cleaned)) continue;
    curBullets.push(cleaned);
  }
  flush();
  return sections.length > 0 ? sections : fallbackItems;
}
