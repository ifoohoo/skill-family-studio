// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 结构化 JSON 人读摘要与智能重名消歧算法（前后端同构，零 Node 内置依赖）。
 */

import { createTranslator, getLocale } from '../i18n.mjs';
import {
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  splitPathParts,
  stripLeadingMachineIdPrefix,
} from './identity.mjs';

export function summarizeStructuredJsonForHumans(parsedJson, fallbackTitle = '', locale = null) {
  const t = createTranslator(locale && typeof locale === 'object' ? locale.locale : (locale ?? getLocale())).t;
  const titleHint = stripLeadingMachineIdPrefix(fallbackTitle) || t('semantics.structured_record');
  if (!parsedJson || typeof parsedJson !== 'object') {
    return { headline: t('semantics.titlehint_none_structured_item', { title_hint: titleHint }), bullets: [] };
  }

  if (Array.isArray(parsedJson)) {
    return {
      headline: t('semantics.titlehint_total_parsedjson_length_item_count_record', { title_hint: titleHint, length: parsedJson.length }),
      bullets: parsedJson.slice(0, 4).map((item, idx) => {
        if (item && typeof item === 'object') {
          const itemLabel = stripLeadingMachineIdPrefix(item.title || item.description || item.summary || item.name || '');
          return itemLabel || t('semantics.idx_1_item_count_record', { idx: idx + 1 });
        }
        return String(item ?? t('semantics.idx_1_item_count_record', { idx: idx + 1 }));
      }),
    };
  }

  // 1. SFT 测试运行收据 (sft-runs.json / results / runs)
  const latestRunObj = Array.isArray(parsedJson.runs) && parsedJson.runs.length > 0
    ? parsedJson.runs[parsedJson.runs.length - 1]
    : parsedJson;
  const runList = Array.isArray(latestRunObj?.items)
    ? latestRunObj.items
    : (Array.isArray(latestRunObj?.results) ? latestRunObj.results : null);
  if (runList && (latestRunObj.verdict !== undefined || latestRunObj.passed !== undefined || Array.isArray(parsedJson.runs))) {
    let passed = 0;
    let skipped = 0;
    let failed = 0;
    for (const r of runList) {
      const disp = String(r?.disposition || '').toLowerCase();
      const verd = String(r?.verdict || '').toLowerCase();
      if (disp.includes('skip') || verd === 'skipped' || verd === 'not-evaluated') skipped++;
      else if (r?.passed === true || verd === 'passed' || verd === 'pass') passed++;
      else failed++;
    }
    const parts = [t('semantics.total_verify_runlist_length_item', { length: runList.length }), t('semantics.pass_passed_item', { passed: passed })];
    if (skipped > 0) parts.push(t('semantics.skipped_by_scope_skipped_item', { skipped: skipped }));
    if (failed > 0) parts.push(t('semantics.failed_item', { failed: failed }));
    const bullets = runList.slice(0, 5).map(r => {
      const label = stripLeadingMachineIdPrefix(r.title || r.description || r.reason || '') || t('semantics.verify_item');
      const st = (String(r?.disposition || '').includes('skip') || r?.verdict === 'not-evaluated')
        ? t('semantics.skipped')
        : (r?.passed === true || r?.verdict === 'passed' ? t('semantics.pass') : t('semantics.failed'));
      return `${st}：${label}`;
    });
    return {
      headline: t('semantics.automated_measured_receipt_parts_join', { join: parts.join('，') }),
      bullets,
    };
  }

  // 2. SFT 测试验收方案 (acceptanceCriteria)
  if (Array.isArray(parsedJson.acceptanceCriteria)) {
    const acs = parsedJson.acceptanceCriteria;
    const planItems = Array.isArray(parsedJson.items) ? parsedJson.items : [];
    const bullets = acs.slice(0, 5).map((ac, i) => {
      const desc = stripLeadingMachineIdPrefix(ac?.description || ac?.title || '') || t('semantics.acceptance_condition_i_1', { i: i + 1 });
      return ac?.requireDirectBehavior ? t('semantics.desc_require_direct_behavior_verify', { desc: desc }) : desc;
    });
    return {
      headline: planItems.length
        ? t('semantics.test_plan_headline_with_tasks', { acsCount: acs.length, planCount: planItems.length })
        : t('semantics.test_plan_headline_no_tasks', { acsCount: acs.length }),
      bullets,
    };
  }

  // 3. 制品与代码版本锁 (locks)
  if (Array.isArray(parsedJson.locks)) {
    const locks = parsedJson.locks;
    const implCount = locks.filter(l => String(l?.relation || l?.kind || '').includes('implement')).length;
    const verCount = locks.filter(l => String(l?.relation || l?.kind || '').includes('verif')).length;
    const detailParts = [t('semantics.total_lock_locks_length_item_count_trace_relation', { length: locks.length })];
    if (implCount || verCount) {
      detailParts.push(t('semantics.implements_implcount_item_count_verifies_vercount_item_count', { impl_count: implCount, ver_count: verCount }));
    }
    return {
      headline: t('semantics.artifact_code_version_lock_detailparts_join', { join: detailParts.join('，') }),
      bullets: locks.slice(0, 4).map(l => {
        const art = humanizeDocumentBaseTitle(l?.artifact?.path || '', '', locale);
        const src = humanizeDocumentBaseTitle(l?.source?.path || '', '', locale);
        return art && src ? `${art} ← ${src}` : (art || src || t('semantics.locked_file_hash'));
      }),
    };
  }

  // 4. 跨项目需求拆派清单 (portfolio-allocations)
  if (Array.isArray(parsedJson.items) && parsedJson.items.some(it => it && ('allocations' in it || 'disposition' in it))) {
    const items = parsedJson.items;
    const activeCount = items.filter(it => !['deferred', 'merged', 'abandoned'].includes(String(it?.disposition || ''))).length;
    return {
      headline: t('semantics.project_requirement_allocation_list_total_register_items_length_item_requirement_active_delivery', { length: items.length, active_count: activeCount }),
      bullets: items.slice(0, 5).map(it => t('semantics.allocation_item_line', {
        item: stripLeadingMachineIdPrefix(it?.title || '') || t('semantics.requirement_item'),
        status: formatHumanStatus(it?.disposition || 'allocated', locale),
      })),
    };
  }

  // 5. 上游规划绑定清单 (upstream-bindings)
  if (Array.isArray(parsedJson.bindings)) {
    return {
      headline: t('semantics.upstream_binding_list_total_parsedjson_bindings_length_item_upstream_design_basis', { length: parsedJson.bindings.length }),
      bullets: parsedJson.bindings.slice(0, 5).map(b => stripLeadingMachineIdPrefix(b?.upstreamTitle || b?.localTitle || '') || humanizeDocumentBaseTitle(b?.localPath || '', '', locale)),
    };
  }

  // 6. 失效清单 / 变更分流记录
  if (Array.isArray(parsedJson.items) && parsedJson.items.length > 0) {
    return {
      headline: t('semantics.titlehint_total_record_parsedjson_items_length_count_item', { title_hint: titleHint, length: parsedJson.items.length }),
      bullets: parsedJson.items.slice(0, 5).map((it, idx) => (
        stripLeadingMachineIdPrefix(it?.title || it?.summary || it?.description || it?.reason || '')
        || humanizeDocumentBaseTitle(it?.path || it?.filePath || '', '', locale)
        || t('semantics.idx_1_item', { idx: idx + 1 })
      )),
    };
  }

  // 7. 插件或包配置 (package.json / plugin.json)
  if (typeof parsedJson.name === 'string' && (parsedJson.version || parsedJson.description || parsedJson.displayName)) {
    const label = parsedJson.displayName || parsedJson.description || parsedJson.name;
    const ver = parsedJson.version ? t('semantics.version_v_string_parsedjson_version_replace_v_i', { parsed_json: String(parsedJson.version).replace(/^v/i, '') }) : '';
    const bullets = [];
    if (parsedJson.description && parsedJson.description !== label) bullets.push(String(parsedJson.description));
    if (parsedJson.scripts && typeof parsedJson.scripts === 'object') {
      bullets.push(t('semantics.row_object_keys_parsedjson_scripts_length_item', { keys: Object.keys(parsedJson.scripts).length }));
    }
    if (parsedJson.dependencies && typeof parsedJson.dependencies === 'object') {
      bullets.push(t('semantics.run_object_keys_parsedjson_dependencies_length_item', { keys: Object.keys(parsedJson.dependencies).length }));
    }
    return {
      headline: `${stripLeadingMachineIdPrefix(label)}${ver}`,
      bullets,
    };
  }

  // 8. 通用业务摘要回退（不罗列内部字段英文键名）
  const explicitProse = parsedJson.summary || parsedJson.description || parsedJson.reason || parsedJson.message || parsedJson.title || '';
  if (typeof explicitProse === 'string' && explicitProse.trim().length >= 4) {
    return {
      headline: stripLeadingMachineIdPrefix(explicitProse.trim()),
      bullets: [],
    };
  }

  const entryCount = Object.keys(parsedJson).filter(k => !k.startsWith('_') && k !== '$schema').length;
  return {
    headline: t('semantics.titlehint_total_record_entrycount_item_config_and_status', { title_hint: titleHint, entry_count: entryCount }),
    bullets: [],
  };
}

export function normalizeDisambigTitle(title = '') {
  return String(title ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function extractPathDisambiguator(relPath = '', fallbackId = '') {
  const { segs, baseName } = splitPathParts(relPath);
  const verMatch = /(?:^|[-_.])(v\d+(?:\.\d+)*)(?:[-_.]|$)/i.exec(baseName) || /(?:^|\/)(v\d+(?:\.\d+)*)(?:\/|$)/i.exec(relPath);
  if (verMatch) return verMatch[1].toLowerCase();
  if (segs.length >= 2) {
    const parent = segs[segs.length - 2];
    if (parent && !['src', 'artifacts', 'docs', 'test', 'tests'].includes(parent.toLowerCase())) {
      return parent;
    }
    if (segs.length >= 3) {
      return `${segs[segs.length - 3]}/${parent}`;
    }
    return parent;
  }
  const cleanId = String(fallbackId ?? '').trim();
  return cleanId ? `#${cleanId.replace(/^#+/, '')}` : '';
}

export function computeDisambiguatedLabels(items, {
  getTitle = item => item?.displayTitle || item?.title || '',
  getId = item => item?.id || item?.code || item?.uid || '',
  getContextHint = item => extractPathDisambiguator(item?.path || item?.relPath || item?.sourcePath || '', ''),
  locale = null,
} = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const t = createTranslator(locale && typeof locale === 'object' ? locale.locale : (locale ?? getLocale())).t;

  const groups = new Map();
  const entries = items.map((item, index) => {
    const rawTitle = String(getTitle(item, index) ?? '').trim() || t('semantics.unnamed_item');
    const norm = normalizeDisambigTitle(rawTitle);
    const id = String(getId(item, index) ?? '').trim();
    const contextHint = String(getContextHint?.(item, index) ?? '').trim();
    const rec = { item, index, title: rawTitle, norm, id, contextHint };
    if (!groups.has(norm)) groups.set(norm, []);
    groups.get(norm).push(rec);
    return rec;
  });

  return entries.map(rec => {
    const peers = groups.get(rec.norm) || [rec];
    if (peers.length <= 1) {
      return {
        title: rec.title,
        isColliding: false,
        disambigSuffix: '',
        fullLabel: rec.title,
      };
    }

    let hint = rec.contextHint;
    const sameHintPeers = hint ? peers.filter(p => p.contextHint === hint) : peers;
    if (!hint || sameHintPeers.length > 1) {
      const compactId = rec.id
        ? `#${rec.id.replace(/^[a-z_]+:/i, '').replace(/^#+/, '')}`
        : `#${peers.indexOf(rec) + 1}`;
      hint = hint && sameHintPeers.length > 1 && compactId
        ? `${hint} / ${compactId}`
        : compactId;
    }

    return {
      title: rec.title,
      isColliding: true,
      disambigSuffix: hint,
      fullLabel: `${rec.title}（${hint}）`,
    };
  });
}

export function disambiguateItems(items, getTitle, getDisambiguator, locale = null) {
  return computeDisambiguatedLabels(items, {
    getTitle,
    getId: (item, idx) => item?.id || item?.code || item?.uid || String(idx + 1),
    getContextHint: getDisambiguator,
    locale,
  });
}
