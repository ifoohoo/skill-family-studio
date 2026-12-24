// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 能力模块归类、模型/发布/会话职责人读化与变更原因清洗（前后端同构，零 Node 内置依赖）。
 */

import { createTranslator, getLocale } from '../i18n.mjs';

function translatorFor(locale) {
  return createTranslator(locale && typeof locale === 'object' ? locale.locale : (locale ?? getLocale()));
}

export function classifyCapabilityModule(relPath = '', locale = null) {
  const t = translatorFor(locale).t;
  const norm = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const lower = norm.toLowerCase();
  if (!lower) return t('semantics.implementation');

  if (/\/ui\/|\.css$|index\.html$|prototypes\/.*\.html$/i.test(norm)) {
    return t('semantics.workbench_ui');
  }
  if (/(?:^|\/)(?:server|studio-collector-server|webapp-supervisor|app-installer)\.mjs$/i.test(norm)) {
    return t('semantics.local_api');
  }
  if (/execution-driver|(?:^|\/)(?:stage-pipeline|runtime-bridge|runtime-store|session-fleet|task-session-binding|handoff-collector|stb-bridge)\.mjs$/i.test(norm)) {
    return t('semantics.agent_row');
  }
  if (/artifacts\/requirements\/|requirements-manager\.mjs$|requirements-ledger/i.test(norm)) {
    return t('semantics.requirement_ledger');
  }
  if (/artifacts\/(?:user-)?stories\/|user-story/i.test(norm)) {
    return t('semantics.user_story');
  }
  if (/artifacts\/features\/|artifacts\/prd/i.test(norm)) {
    return t('semantics.feature_define');
  }
  if (/artifacts\/scenarios\/|artifacts\/e2e\/|blind-eval/i.test(norm)) {
    return t('semantics.scenario_sem_identity');
  }
  if (/artifacts\/(?:design|architecture|domain)\/|archify|graph-layout\.mjs$|diagram-svg\.mjs$/i.test(norm)) {
    return t('semantics.design_sem_identity');
  }
  if (/artifacts\/(?:specs|plans)\/|^plans\//i.test(norm)) {
    return t('semantics.spec_sem_identity');
  }
  if (/(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[a-z0-9]+$|artifacts\/tests\/|test-suite-runner\.mjs$/i.test(norm)) {
    return t('semantics.automated_verify_sem_labels_and_capability');
  }
  if (/(?:^|\/)skills\/|skill\.md$|\.agents\/|\.claude\/|(?:^|\/)(?:agents|claude)\.md$/i.test(norm)) {
    return t('semantics.skill_sem_identity');
  }
  if (/(?:^|\/)(?:package\.json|pnpm-[^/]+|plugin\.json|artifact-graph\.config\.ya?ml|public-release\.json|profile\.json|mkdocs\.yml)|\.projen|release-skill|^scripts\//i.test(norm)) {
    return t('semantics.release_config_sem_identity');
  }
  if (/\.(?:xlsx|xls|csv|tsv)$|sheet-guard\.mjs$/i.test(norm)) {
    return t('semantics.business_data_table');
  }
  if (/\.(?:md|mdx|txt)$|^docs\/|(?:^|\/)(?:readme|user-guide|changelog)\.md$/i.test(norm)) {
    return t('semantics.description_spec_doc');
  }
  return t('semantics.implementation');
}

export function summarizePathsByCapability(paths, { maxAreas = 3, verb = '', locale = null } = {}) {
  if (!Array.isArray(paths) || paths.length === 0) return '';
  const tr = translatorFor(locale);
  const t = tr.t;
  const uniquePaths = [];
  const seen = new Set();
  for (const raw of paths) {
    const clean = String(raw ?? '').replace(/\\/g, '/').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    uniquePaths.push(clean);
  }
  const total = uniquePaths.length;
  if (total === 0) return '';

  const areaCounts = new Map();
  for (const p of uniquePaths) {
    const area = classifyCapabilityModule(p, locale);
    areaCounts.set(area, (areaCounts.get(area) || 0) + 1);
  }
  const orderedAreas = [...areaCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);
  const verbText = verb || t('semantics.text_sem_labels_and_capability');
  const cap = Math.max(1, Number(maxAreas) || 3);

  if (orderedAreas.length === 1) {
    return total === 1
      ? t('semantics.path_summary_single_area_one', { verb: verbText, area: orderedAreas[0] })
      : t('semantics.path_summary_single_area_many', { verb: verbText, area: orderedAreas[0], total: total });
  }
  if (orderedAreas.length <= cap) {
    const areas = tr.formatList(orderedAreas);
    return total === 1
      ? t('semantics.path_summary_areas_one', { verb: verbText, areas: areas })
      : t('semantics.path_summary_areas_many', { verb: verbText, areas: areas, total: total });
  }
  const limitedAreas = tr.formatList(orderedAreas.slice(0, cap));
  return total === 1
    ? t('semantics.path_summary_more_areas_one', { verb: verbText, areas: limitedAreas, areaCount: orderedAreas.length })
    : t('semantics.path_summary_more_areas_many', { verb: verbText, areas: limitedAreas, areaCount: orderedAreas.length, total: total });
}

function capitalizeWord(word = '') {
  const s = String(word || '');
  return s ? `${s[0].toUpperCase()}${s.slice(1).toLowerCase()}` : '';
}

export function humanizeModelLabel(modelId, host = '', locale = null) {
  const t = translatorFor(locale).t;
  const raw = String(modelId ?? '').trim();
  if (!raw) {
    const hostFallback = String(host ?? '').trim();
    return hostFallback ? t('semantics.hostfallback_default_model', { host_fallback: hostFallback }) : '';
  }
  const core = raw
    .replace(/[-_]+(?:minimal|low|medium|x*high|max|preview|latest)$/i, '')
    .replace(/[-_]+tiered$/i, '')
    .replace(/[-_]+(?:minimal|low|medium|x*high|max)$/i, '');

  const geminiMatch = /^gemini[-_]*(\d+(?:\.\d+)?)(?:[-_]+(.+))?$/i.exec(core);
  if (geminiMatch) {
    const ver = geminiMatch[1];
    const rest = (geminiMatch[2] || '').toLowerCase();
    if (rest.includes('carbon') || rest.includes('pro') || rest.includes('ultra')) return `Gemini ${ver} Pro`;
    if (rest.includes('lite')) return `Gemini ${ver} Flash-Lite`;
    if (rest.includes('hydrogen') || rest.includes('flash')) return `Gemini ${ver} Flash`;
    return `Gemini ${ver}`;
  }

  const claudeTierFirst = /^claude[-_]+(opus|sonnet|haiku)[-_]+(\d+)(?:[-_.](\d+))?(?:[-_]+\d{8})?$/i.exec(core);
  if (claudeTierFirst) {
    const tier = capitalizeWord(claudeTierFirst[1]);
    const ver = claudeTierFirst[3] ? `${claudeTierFirst[2]}.${claudeTierFirst[3]}` : claudeTierFirst[2];
    return `Claude ${tier} ${ver}`;
  }

  const claudeVerFirst = /^claude[-_]+(\d+)(?:[-_.](\d+))?[-_]+(opus|sonnet|haiku)(?:[-_]+\d{8})?$/i.exec(core);
  if (claudeVerFirst) {
    const tier = capitalizeWord(claudeVerFirst[3]);
    const ver = claudeVerFirst[2] ? `${claudeVerFirst[1]}.${claudeVerFirst[2]}` : claudeVerFirst[1];
    return `Claude ${tier} ${ver}`;
  }

  const gptMatch = /^gpt[-_]+(\d+(?:\.\d+)?)(?:[-_]+(codex|mini|nano|pro))?/i.exec(core);
  if (gptMatch) {
    const ver = gptMatch[1];
    const sub = (gptMatch[2] || '').toLowerCase();
    const subLabel = sub === 'codex' ? ' Codex' : sub ? ` ${capitalizeWord(sub)}` : '';
    return `GPT-${ver}${subLabel}`;
  }

  if (/^deepseek[-_]+reasoner/i.test(core)) return 'DeepSeek R1';
  if (/^deepseek[-_]+chat/i.test(core)) return 'DeepSeek V3';
  if (/^codex$/i.test(core)) return 'OpenAI Codex';

  const cleanTokens = core.split(/[-_]+/).filter(Boolean).map(tok => {
    if (/^(?:gpt|api|cli|ai|ui|v\d+)$/i.test(tok)) return tok.toUpperCase();
    if (/^\d/.test(tok)) return tok;
    return capitalizeWord(tok);
  });
  return cleanTokens.join(' ') || raw;
}

export function humanizeReleaseLabel(releaseId, version = '', projectTitle = '', locale = null) {
  const t = translatorFor(locale).t;
  const cleanVer = String(version ?? '').trim();
  const cleanRel = String(releaseId ?? '').trim();
  const cleanProj = String(projectTitle ?? '').trim();

  let verPart = '';
  if (cleanVer && !/^rel-/i.test(cleanVer)) {
    if (/正式版|候选版|预览版|版$/.test(cleanVer)) {
      verPart = cleanVer;
    } else {
      const normalizedV = /^v\d/i.test(cleanVer) ? cleanVer : (/^\d/.test(cleanVer) ? `v${cleanVer}` : cleanVer);
      verPart = t('semantics.normalizedv_stable', { normalized_v: normalizedV });
    }
  } else {
    const embeddedVer = /(?:^|[-_])(v\d+(?:\.\d+)*)(?:[-_]|$)/i.exec(cleanRel);
    verPart = embeddedVer ? t('semantics.embeddedver_1_tolowercase_stable', { embedded_ver: embeddedVer[1].toLowerCase() }) : t('semantics.v1_0_stable');
  }

  return cleanProj ? `${cleanProj}（${verPart}）` : verPart;
}

const ENGLISH_ROLE_PHRASES_I18N = Object.freeze({
  list: [
  [/\bui\s+architecture\b/gi, 'semantics.ui'],
  [/\bfrontend\s+ui\b/gi, 'semantics.frontend_ui'],
  [/\bclean\s+shell\b/gi, 'semantics.text_sem_labels_and_capability_2'],
  [/\bbackend\s+api\b/gi, 'semantics.backend_api'],
  [/\bbackend\s+projection\b/gi, 'semantics.backend'],
  [/\be2e\s+test\b/gi, 'semantics.test'],
  [/\bartifact\s+contract\b/gi, 'semantics.artifact_contract'],
  [/\bblind\s+walk(?:er)?\b/gi, 'semantics.blind_test'],
  [/\bblueprint\s+baseline\b/gi, 'semantics.baseline'],
  [/\btest\s+runner\b/gi, 'semantics.test_run'],
  [/\btest\s+contract\b/gi, 'semantics.test_contract'],
  [/\buser\s+journeys?\b/gi, 'semantics.user'],
  [/\bcodebase\b/gi, 'semantics.code'],
  [/\brequirements?\b/gi, 'semantics.requirement'],
  [/\binteraction\b/gi, 'semantics.text_sem_labels_and_capability_3'],
  [/\bremediation\b/gi, 'semantics.text_sem_labels_and_capability_4'],
  [/\bvisual\b/gi, 'semantics.text_sem_labels_and_capability_5'],
  [/\bovernight\b/gi, 'semantics.text_sem_labels_and_capability_6'],
  [/\bui\b/gi, 'semantics.ui_sem_labels_and_capability'],
  [/\bfrontend\b/gi, 'semantics.frontend'],
  [/\bbackend\b/gi, 'semantics.backend_sem_labels_and_capability'],
  [/\barchitecture\b/gi, 'semantics.text_sem_labels_and_capability_7'],
  [/\bapi\b/gi, 'semantics.api'],
  [/\bdatabase\b/gi, 'semantics.text_sem_labels_and_capability_8'],
  [/\bsecurity\b/gi, 'semantics.security'],
  [/\bresearcher\b/gi, 'semantics.text_sem_labels_and_capability_9'],
  [/\bexplorer\b/gi, 'semantics.text_sem_labels_and_capability_10'],
  [/\breviewer\b/gi, 'semantics.separate_review'],
  [/\bauditor\b/gi, 'semantics.audit'],
  [/\bdebugger\b/gi, 'semantics.text_sem_labels_and_capability_11'],
  [/\btester\b/gi, 'semantics.verify_test'],
  [/\bverifier\b/gi, 'semantics.verify_sem_labels_and_capability'],
  [/\bqualifier\b/gi, 'semantics.verify_sem_labels_and_capability_2'],
  [/\bmaintainer\b/gi, 'semantics.text_sem_labels_and_capability_12'],
  [/\bengineer\b/gi, 'semantics.implementation_sem_labels_and_capability'],
  [/\bimplementer\b/gi, 'semantics.implementation_sem_labels_and_capability_2'],
  [/\bbuilder\b/gi, 'semantics.module'],
  [/\bworker\b/gi, 'semantics.row_subsession'],
  [/\bcoordinator\b/gi, 'semantics.master'],
  ],
});

export function humanizeSessionDuty(rawDuty = '', sessionId = '', { isParent = false, locale = null } = {}) {
  const t = translatorFor(locale).t;
  const clean = String(rawDuty ?? '').replace(/\u00b7/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanSid = String(sessionId ?? '').trim();

  if (!clean || clean === cleanSid || /^(?:sess-|conv-|agent-|subagent-|[0-9a-f]{8}-[0-9a-f-]{12,})/i.test(clean)) {
    return isParent ? t('semantics.master_session') : t('semantics.item_row_subsession');
  }
  if (/[\u4e00-\u9fff]/.test(clean)) {
    return clean;
  }

  const dutyConjunction = t('semantics.duty_conjunction');
  let translated = clean.replace(/\s*(?:&|\band\b|,|\/)\s*/gi, dutyConjunction);
  let hitCount = 0;
  for (const [re, key] of ENGLISH_ROLE_PHRASES_I18N.list) {
    if (re.test(translated)) {
      hitCount++;
      translated = translated.replace(re, () => t(key));
    }
  }
  if (hitCount > 0 && !/[A-Za-z]{4,}/.test(translated)) {
    return translated.replace(/\s+/g, '').replace(/与{2,}/g, dutyConjunction).replace(/^与|与$/g, '') || clean;
  }
  if (hitCount > 0) {
    return translated.replace(/\s{2,}/g, ' ').replace(/与{2,}/g, dutyConjunction).replace(/^与|与$/g, '').trim() || clean;
  }
  return isParent ? t('semantics.master_clean', { clean: clean }) : t('semantics.item_subsession_clean', { clean: clean });
}

export function cleanChangeReasonText(rawReason = '', titleMap = null, locale = null) {
  const t = translatorFor(locale).t;
  let txt = String(rawReason ?? '').replace(/\u00b7/g, ' ').replace(/`/g, '').replace(/\s+/g, ' ').trim();
  if (!txt) return '';
  if (titleMap && typeof titleMap.get === 'function') {
    txt = txt.replace(/\b(REQ-[A-Za-z0-9_-]+|STU\d+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)(?:…|\.{2,})?\b/g, (full, code) => {
      let hit = titleMap.get(code) || titleMap.get(code.toUpperCase());
      if (!hit && code.length >= 12) {
        const upperPrefix = code.toUpperCase();
        for (const [k, v] of titleMap.entries()) {
          if (k.toUpperCase().startsWith(upperPrefix)) {
            hit = v;
            break;
          }
        }
      }
      return hit ? `「${hit}」` : full;
    });
  }
  txt = txt
    .replace(/[（(]([^）)「」]*?\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)\b[^）)「」]*?)[)）]/gi, (_m, inner) => {
      const stripped = inner
        .replace(/\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)\b(?:\s*[~～\-]\s*(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|S-\d+))?/gi, '')
        .replace(/^[\s,、/\u00b7\-—:：]+|[\s,、/\u00b7\-—:：]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      return stripped ? `（${stripped}）` : '';
    })
    .replace(/\s*[\/、,，]\s*\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)(?:…|\.{2,})?\b(?:\s*[~～\-]\s*(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|S-\d+))?/gi, '')
    .replace(/\b(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|REQ-[A-Za-z0-9_-]+|S-\d+|US-[A-Za-z0-9_-]+|SPEC-[A-Za-z0-9_-]+|E2E-[A-Za-z0-9_-]+|CHG-[A-Za-z0-9_-]+)(?:…|\.{2,})?(?:\s*[~～\-]\s*(?:STU\d+|AC\d+|TC-[A-Za-z0-9_-]+|S-\d+))?\s*[\/、,，]?\s*/gi, '')
    .replace(/(?:(?:packages|artifacts|\.\.\/\.runs|\.release-skill)\/[A-Za-z0-9_./*-]+|plans\/\*\.md|design-[a-z0-9-]+\.md)/gi, rawPath => {
      if (/^plans\/\*\.md$/i.test(rawPath)) return t('semantics.spec_sem_identity');
      if (/^design-[a-z0-9-]+\.md$/i.test(rawPath)) return t('semantics.design_sem_identity');
      return classifyCapabilityModule(rawPath, locale);
    })
    .replace(/§\d+\s*HANDOFF_NOTE/gi, t('semantics.handoff_note'))
    .replace(/\bJSON\s+ABI\b/gi, t('semantics.structured_invocation_protocol'))
    .replace(/\bABI\b/g, t('semantics.api_invocation_protocol'))
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，、/—\-:：]+|[\s,，、/—\-:：]+$/g, '')
    .trim();
  return txt;
}

export function formatEntityHoverTooltip({ title = '', id = '', path = '', extra = null, locale = null } = {}) {
  const t = translatorFor(locale).t;
  const lines = [];
  const cleanTitle = String(title ?? '').replace(/\u00b7/g, ' ').trim();
  const cleanId = String(id ?? '').replace(/\u00b7/g, ' ').trim();
  const cleanPath = String(path ?? '').replace(/\u00b7/g, ' ').trim();

  if (cleanTitle) lines.push(cleanTitle);
  if (cleanId && cleanId !== cleanTitle) lines.push(t('semantics.cleanid', { clean_id: cleanId }));
  if (cleanPath && cleanPath !== cleanId) lines.push(t('semantics.cleanpath', { clean_path: cleanPath }));

  if (Array.isArray(extra)) {
    for (const line of extra) {
      const s = String(line ?? '').replace(/\u00b7/g, ' ').trim();
      if (s) lines.push(s);
    }
  } else if (typeof extra === 'string' && extra.trim()) {
    lines.push(extra.replace(/\u00b7/g, ' ').trim());
  }

  return lines.join('\n');
}
