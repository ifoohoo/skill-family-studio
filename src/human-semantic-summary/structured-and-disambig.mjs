// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 结构化 JSON 人读摘要与智能重名消歧算法（前后端同构，零 Node 内置依赖）。
 */

import {
  formatHumanStatus,
  humanizeDocumentBaseTitle,
  splitPathParts,
  stripLeadingMachineIdPrefix,
} from './identity.mjs';

export function summarizeStructuredJsonForHumans(parsedJson, fallbackTitle = '') {
  const titleHint = stripLeadingMachineIdPrefix(fallbackTitle) || '结构化记录';
  if (!parsedJson || typeof parsedJson !== 'object') {
    return { headline: `${titleHint}：暂无可解析的结构化条目`, bullets: [] };
  }

  if (Array.isArray(parsedJson)) {
    return {
      headline: `${titleHint}：共包含 ${parsedJson.length} 条记录`,
      bullets: parsedJson.slice(0, 4).map((item, idx) => {
        if (item && typeof item === 'object') {
          const itemLabel = stripLeadingMachineIdPrefix(item.title || item.description || item.summary || item.name || '');
          return itemLabel || `第 ${idx + 1} 条记录`;
        }
        return String(item ?? `第 ${idx + 1} 条记录`);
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
    const parts = [`共核验 ${runList.length} 项`, `通过 ${passed} 项`];
    if (skipped > 0) parts.push(`按范围跳过 ${skipped} 项`);
    if (failed > 0) parts.push(`未通过 ${failed} 项`);
    const bullets = runList.slice(0, 5).map(r => {
      const label = stripLeadingMachineIdPrefix(r.title || r.description || r.reason || '') || '验证项';
      const st = (String(r?.disposition || '').includes('skip') || r?.verdict === 'not-evaluated')
        ? '已跳过'
        : (r?.passed === true || r?.verdict === 'passed' ? '通过' : '未通过');
      return `${st}：${label}`;
    });
    return {
      headline: `自动化实测收据：${parts.join('，')}`,
      bullets,
    };
  }

  // 2. SFT 测试验收方案 (acceptanceCriteria)
  if (Array.isArray(parsedJson.acceptanceCriteria)) {
    const acs = parsedJson.acceptanceCriteria;
    const planItems = Array.isArray(parsedJson.items) ? parsedJson.items : [];
    const bullets = acs.slice(0, 5).map((ac, i) => {
      const desc = stripLeadingMachineIdPrefix(ac?.description || ac?.title || '') || `验收条件 ${i + 1}`;
      return ac?.requireDirectBehavior ? `${desc}（要求直接行为验证）` : desc;
    });
    return {
      headline: `测试验收方案：共定义 ${acs.length} 条验收标准${planItems.length ? `与 ${planItems.length} 项测试任务` : ''}`,
      bullets,
    };
  }

  // 3. 制品与代码版本锁 (locks)
  if (Array.isArray(parsedJson.locks)) {
    const locks = parsedJson.locks;
    const implCount = locks.filter(l => String(l?.relation || l?.kind || '').includes('implement')).length;
    const verCount = locks.filter(l => String(l?.relation || l?.kind || '').includes('verif')).length;
    const detailParts = [`共锁定 ${locks.length} 条追溯关系`];
    if (implCount || verCount) {
      detailParts.push(`含代码实现 ${implCount} 条、测试验证 ${verCount} 条`);
    }
    return {
      headline: `制品与代码版本锁：${detailParts.join('，')}`,
      bullets: locks.slice(0, 4).map(l => {
        const art = humanizeDocumentBaseTitle(l?.artifact?.path || '', '');
        const src = humanizeDocumentBaseTitle(l?.source?.path || '', '');
        return art && src ? `${art} ← ${src}` : (art || src || '已锁定文件哈希');
      }),
    };
  }

  // 4. 跨项目需求拆派清单 (portfolio-allocations)
  if (Array.isArray(parsedJson.items) && parsedJson.items.some(it => it && ('allocations' in it || 'disposition' in it))) {
    const items = parsedJson.items;
    const activeCount = items.filter(it => !['deferred', 'merged', 'abandoned'].includes(String(it?.disposition || ''))).length;
    return {
      headline: `跨项目需求拆派清单：共登记 ${items.length} 项需求（活跃交付 ${activeCount} 项）`,
      bullets: items.slice(0, 5).map(it => `${stripLeadingMachineIdPrefix(it?.title || '') || '需求条目'}：${formatHumanStatus(it?.disposition || 'allocated')}`),
    };
  }

  // 5. 上游规划绑定清单 (upstream-bindings)
  if (Array.isArray(parsedJson.bindings)) {
    return {
      headline: `上游规划绑定清单：共关联 ${parsedJson.bindings.length} 项上游设计依据`,
      bullets: parsedJson.bindings.slice(0, 5).map(b => stripLeadingMachineIdPrefix(b?.upstreamTitle || b?.localTitle || '') || humanizeDocumentBaseTitle(b?.localPath || '')),
    };
  }

  // 6. 失效清单 / 变更分流记录
  if (Array.isArray(parsedJson.items) && parsedJson.items.length > 0) {
    return {
      headline: `${titleHint}：共记录 ${parsedJson.items.length} 个事项`,
      bullets: parsedJson.items.slice(0, 5).map((it, idx) => (
        stripLeadingMachineIdPrefix(it?.title || it?.summary || it?.description || it?.reason || '')
        || humanizeDocumentBaseTitle(it?.path || it?.filePath || '', '')
        || `第 ${idx + 1} 项`
      )),
    };
  }

  // 7. 插件或包配置 (package.json / plugin.json)
  if (typeof parsedJson.name === 'string' && (parsedJson.version || parsedJson.description || parsedJson.displayName)) {
    const label = parsedJson.displayName || parsedJson.description || parsedJson.name;
    const ver = parsedJson.version ? `（版本 v${String(parsedJson.version).replace(/^v/i, '')}）` : '';
    const bullets = [];
    if (parsedJson.description && parsedJson.description !== label) bullets.push(String(parsedJson.description));
    if (parsedJson.scripts && typeof parsedJson.scripts === 'object') {
      bullets.push(`内置可执行脚本 ${Object.keys(parsedJson.scripts).length} 项`);
    }
    if (parsedJson.dependencies && typeof parsedJson.dependencies === 'object') {
      bullets.push(`声明运行依赖 ${Object.keys(parsedJson.dependencies).length} 项`);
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
    headline: `${titleHint}（共记录 ${entryCount} 项配置与状态信息）`,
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
} = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const groups = new Map();
  const entries = items.map((item, index) => {
    const rawTitle = String(getTitle(item, index) ?? '').trim() || '未命名条目';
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

export function disambiguateItems(items, getTitle, getDisambiguator) {
  return computeDisambiguatedLabels(items, {
    getTitle,
    getId: (item, idx) => item?.id || item?.code || item?.uid || String(idx + 1),
    getContextHint: getDisambiguator,
  });
}
