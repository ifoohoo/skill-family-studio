// @requirement REQ-STUDIO-019
// @feature STU001
// @feature STU022

/**
 * 能力模块归类、模型/发布/会话职责人读化与变更原因清洗（前后端同构，零 Node 内置依赖）。
 */

export function classifyCapabilityModule(relPath = '') {
  const norm = String(relPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  const lower = norm.toLowerCase();
  if (!lower) return '业务逻辑实现';

  if (/\/ui\/|\.css$|index\.html$|prototypes\/.*\.html$/i.test(norm)) {
    return '工作台界面交互';
  }
  if (/(?:^|\/)(?:server|studio-collector-server|webapp-supervisor|app-installer)\.mjs$/i.test(norm)) {
    return '本地服务与接口守卫';
  }
  if (/execution-driver|(?:^|\/)(?:stage-pipeline|runtime-bridge|runtime-store|session-fleet|task-session-binding|handoff-collector|stb-bridge)\.mjs$/i.test(norm)) {
    return '智能体执行驱动与流水线';
  }
  if (/artifacts\/requirements\/|requirements-manager\.mjs$|requirements-ledger/i.test(norm)) {
    return '业务需求台账';
  }
  if (/artifacts\/(?:user-)?stories\/|user-story/i.test(norm)) {
    return '用户故事';
  }
  if (/artifacts\/features\/|artifacts\/prd/i.test(norm)) {
    return '产品特性定义';
  }
  if (/artifacts\/scenarios\/|artifacts\/e2e\/|blind-eval/i.test(norm)) {
    return '业务场景剧本';
  }
  if (/artifacts\/(?:design|architecture|domain)\/|archify|graph-layout\.mjs$|diagram-svg\.mjs$/i.test(norm)) {
    return '架构与交互设计';
  }
  if (/artifacts\/(?:specs|plans)\/|^plans\//i.test(norm)) {
    return '实施规格与变更计划';
  }
  if (/(?:^|\/)(?:test|tests|__tests__)\/|\.(?:test|spec)\.[a-z0-9]+$|artifacts\/tests\/|test-suite-runner\.mjs$/i.test(norm)) {
    return '自动化验证用例';
  }
  if (/(?:^|\/)skills\/|skill\.md$|\.agents\/|\.claude\/|(?:^|\/)(?:agents|claude)\.md$/i.test(norm)) {
    return '技能指令与规则';
  }
  if (/(?:^|\/)(?:package\.json|pnpm-[^/]+|plugin\.json|artifact-graph\.config\.ya?ml|public-release\.json|profile\.json|mkdocs\.yml)|\.projen|release-skill|^scripts\//i.test(norm)) {
    return '工程与发布配置';
  }
  if (/\.(?:xlsx|xls|csv|tsv)$|sheet-guard\.mjs$/i.test(norm)) {
    return '业务数据表格';
  }
  if (/\.(?:md|mdx|txt)$|^docs\/|(?:^|\/)(?:readme|user-guide|changelog)\.md$/i.test(norm)) {
    return '说明与规范文档';
  }
  return '业务逻辑实现';
}

export function summarizePathsByCapability(paths, { maxAreas = 3, verb = '涉及' } = {}) {
  if (!Array.isArray(paths) || paths.length === 0) return '';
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
    const area = classifyCapabilityModule(p);
    areaCounts.set(area, (areaCounts.get(area) || 0) + 1);
  }
  const orderedAreas = [...areaCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  const countSuffix = total === 1 ? '（1 处）' : `（共 ${total} 处改动）`;
  if (orderedAreas.length === 1) {
    return `${verb}${orderedAreas[0]}${countSuffix}`;
  }
  const cap = Math.max(1, Number(maxAreas) || 3);
  if (orderedAreas.length <= cap) {
    return `${verb}${orderedAreas.join('、')}${countSuffix}`;
  }
  return `${verb}${orderedAreas.slice(0, cap).join('、')}等 ${orderedAreas.length} 个模块${countSuffix}`;
}

function capitalizeWord(word = '') {
  const s = String(word || '');
  return s ? `${s[0].toUpperCase()}${s.slice(1).toLowerCase()}` : '';
}

export function humanizeModelLabel(modelId, host = '') {
  const raw = String(modelId ?? '').trim();
  if (!raw) {
    const hostFallback = String(host ?? '').trim();
    return hostFallback ? `${hostFallback} 默认模型` : '';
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

export function humanizeReleaseLabel(releaseId, version = '', projectTitle = '') {
  const cleanVer = String(version ?? '').trim();
  const cleanRel = String(releaseId ?? '').trim();
  const cleanProj = String(projectTitle ?? '').trim();

  let verPart = '';
  if (cleanVer && !/^rel-/i.test(cleanVer)) {
    if (/正式版|候选版|预览版|版$/.test(cleanVer)) {
      verPart = cleanVer;
    } else {
      const normalizedV = /^v\d/i.test(cleanVer) ? cleanVer : (/^\d/.test(cleanVer) ? `v${cleanVer}` : cleanVer);
      verPart = `${normalizedV} 正式版`;
    }
  } else {
    const embeddedVer = /(?:^|[-_])(v\d+(?:\.\d+)*)(?:[-_]|$)/i.exec(cleanRel);
    verPart = embeddedVer ? `${embeddedVer[1].toLowerCase()} 正式版` : 'v1.0 正式版';
  }

  return cleanProj ? `${cleanProj}（${verPart}）` : verPart;
}

const ENGLISH_ROLE_PHRASES = [
  [/\bui\s+architecture\b/gi, '界面架构'],
  [/\bfrontend\s+ui\b/gi, '前端界面'],
  [/\bclean\s+shell\b/gi, '干净外壳'],
  [/\bbackend\s+api\b/gi, '后端接口'],
  [/\bbackend\s+projection\b/gi, '后端数据投影'],
  [/\be2e\s+test\b/gi, '端到端测试'],
  [/\bartifact\s+contract\b/gi, '制品契约'],
  [/\bblind\s+walk(?:er)?\b/gi, '盲测走查'],
  [/\bblueprint\s+baseline\b/gi, '蓝图基线'],
  [/\btest\s+runner\b/gi, '测试运行器'],
  [/\btest\s+contract\b/gi, '测试契约'],
  [/\buser\s+journeys?\b/gi, '用户旅程'],
  [/\bcodebase\b/gi, '代码库'],
  [/\brequirements?\b/gi, '需求管理'],
  [/\binteraction\b/gi, '交互'],
  [/\bremediation\b/gi, '问题修复'],
  [/\bvisual\b/gi, '视觉排版'],
  [/\bovernight\b/gi, '长程巡检'],
  [/\bui\b/gi, '界面'],
  [/\bfrontend\b/gi, '前端'],
  [/\bbackend\b/gi, '后端'],
  [/\barchitecture\b/gi, '架构'],
  [/\bapi\b/gi, '接口'],
  [/\bdatabase\b/gi, '数据存储'],
  [/\bsecurity\b/gi, '安全边界'],
  [/\bresearcher\b/gi, '调研'],
  [/\bexplorer\b/gi, '盘点'],
  [/\breviewer\b/gi, '独立审阅'],
  [/\bauditor\b/gi, '合规审计'],
  [/\bdebugger\b/gi, '故障排查'],
  [/\btester\b/gi, '验证测试'],
  [/\bverifier\b/gi, '结果核验'],
  [/\bqualifier\b/gi, '资格核验'],
  [/\bmaintainer\b/gi, '维护升级'],
  [/\bengineer\b/gi, '研发实现'],
  [/\bimplementer\b/gi, '功能实现'],
  [/\bbuilder\b/gi, '模块构建'],
  [/\bworker\b/gi, '执行子会话'],
  [/\bcoordinator\b/gi, '主控统筹'],
];

export function humanizeSessionDuty(rawDuty = '', sessionId = '', { isParent = false } = {}) {
  const clean = String(rawDuty ?? '').replace(/\u00b7/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanSid = String(sessionId ?? '').trim();

  if (!clean || clean === cleanSid || /^(?:sess-|conv-|agent-|subagent-|[0-9a-f]{8}-[0-9a-f-]{12,})/i.test(clean)) {
    return isParent ? '主控统筹会话' : '专项执行子会话';
  }
  if (/[\u4e00-\u9fff]/.test(clean)) {
    return clean;
  }

  let translated = clean.replace(/\s*(?:&|\band\b|,|\/)\s*/gi, '与');
  let hitCount = 0;
  for (const [re, zh] of ENGLISH_ROLE_PHRASES) {
    if (re.test(translated)) {
      hitCount++;
      translated = translated.replace(re, zh);
    }
  }
  if (hitCount > 0 && !/[A-Za-z]{4,}/.test(translated)) {
    return translated.replace(/\s+/g, '').replace(/与{2,}/g, '与').replace(/^与|与$/g, '') || clean;
  }
  if (hitCount > 0) {
    return translated.replace(/\s{2,}/g, ' ').replace(/与{2,}/g, '与').replace(/^与|与$/g, '').trim() || clean;
  }
  return isParent ? `主控统筹（${clean}）` : `专项子会话（${clean}）`;
}

export function cleanChangeReasonText(rawReason = '', titleMap = null) {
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
    .replace(/§\d+\s*HANDOFF_NOTE/gi, '交接说明')
    .replace(/\bJSON\s+ABI\b/gi, '结构化调用协议')
    .replace(/\bABI\b/g, '接口调用协议')
    .replace(/([\u4e00-\u9fff])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，、/—\-:：]+|[\s,，、/—\-:：]+$/g, '')
    .trim();
  return txt;
}

export function formatEntityHoverTooltip({ title = '', id = '', path = '', extra = null } = {}) {
  const lines = [];
  const cleanTitle = String(title ?? '').replace(/\u00b7/g, ' ').trim();
  const cleanId = String(id ?? '').replace(/\u00b7/g, ' ').trim();
  const cleanPath = String(path ?? '').replace(/\u00b7/g, ' ').trim();

  if (cleanTitle) lines.push(cleanTitle);
  if (cleanId && cleanId !== cleanTitle) lines.push(`标识：${cleanId}`);
  if (cleanPath && cleanPath !== cleanId) lines.push(`位置：${cleanPath}`);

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
