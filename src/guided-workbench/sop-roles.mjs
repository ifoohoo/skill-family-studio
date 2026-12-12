// @requirement REQ-STUDIO-019
// @feature STU009
// @feature STU022
// @scenario S-014
// @scenario S-027
// SOP 与对话草稿中的业务角色提取、短语清洗与内联 Markdown 剥离纯函数。

const PROTECTED_EXACT_ROLE_RE = /^(?:供应商|审批人|负责人|经办人|复核人员|复核负责人|复核人|项目经理|产品经理|运营经理|经理|系统管理员|仓库管理员|冷库管理员|管理员|工程师|开发者|出库复核员|入库验收员|收货检验员|质量检验员|入库检验员|值班巡检员|质量复核专员|合规追溯专员|合规专员|调度专员|QA\s*负责人|质量负责人|冷库运营经理|区域调度主管|区域调度员|冷链司机|承运司机|配送司机|运输司机|货车司机|司机|下游门店|门店店长|门店负责人|门店员工|门店|仓管员|运维班组|设备运维|运维人员|值班人员|值班员|检验员|巡检员|复核员|验收员|调度员|质检员|品控员|采购员|审核员|财务人员|财务|运营人员|运营负责人|客服人员|客服|业务负责人|项目负责人|技术负责人|普通用户|一线员工|班组长)$/;

const INVALID_ROLE_FRAGMENT_RE = /(?:^由(?:同一|当前|系统|模型|脚本|程序|自动|本机|工作台|会话|上下文|主控|子会话)|^(?:频次|职责|要求|说明|清单|分工|权限|范围|边界|场景|步骤|规则|目标|条件|标准|时间|周期|流程|制度|概述|适用范围|核心|相关方|角色|企业质量)$|(?!^(?:管理员|工程师|管理人员)$)^[员人长管理师工手方]|^(?:核员|复员|管员|检员|验员)|自导自演|上下文|禁止|严禁|不得|如果|前提锁死|触发动作|操作步骤|验收场景|章节|行数|全文|如下|以下|如下步骤|：|:|；|;|。|\?|？|!|！|\*\*|__|`)/;

const LEADING_ROLE_PREPOSITION_RE = /^(?:须由|需由|应由|可由|须向|需向|应向|并由|并向|一旦|若由|当由|由其|通知|执行|安排|指派|上报|汇报|联系|告知|协调|移交|交由|提交|送交|报请|抄送|审批(?!人)|核对|确认|负责(?!人)|配合|协同|协助|组织|督促|要求|作为|由|向|对|给|报(?!关)|呈|经(?!理|办人|销商)|同|找|请|当(?!班)|若|让|待|供(?!应商|货)|即|使(?!用)|令|如)\s*/;

const ROLE_NOUN_SUFFIX_RE = /(?:运营经理|调度主管|追溯专员|复核专员|调度专员|合规专员|出库复核员|入库验收员|收货检验员|质量检验员|入库检验员|值班巡检员|复核员|验收员|检验员|巡检员|调度员|质检员|品控员|采购员|审核员|仓管员|值班员|负责人|管理员|班组长|班组|经理|主管|专员|司机|门店|供应商|审批人|经办人|复核人|财务人员|财务|运营人员|客服人员|客服|产品经理|普通用户|一线员工|工程师|开发者|人员|专责|岗位|团队|部门)$/;

function splitCompoundRolePhrase(rawPhrase) {
  const out = [];
  for (const chunk of String(rawPhrase ?? '').split(/[、/／,，]+/)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    if (!/[与和及]/.test(trimmed)) {
      out.push(trimmed);
      continue;
    }
    const tokens = trimmed.split(/([与和及])/);
    let acc = '';
    for (let i = 0; i < tokens.length; i += 1) {
      const tk = tokens[i];
      if (/^[与和及]$/.test(tk)) {
        const leftClean = acc.trim().replace(/\*\*|__/g, '');
        if (leftClean && ROLE_NOUN_SUFFIX_RE.test(leftClean)) {
          out.push(acc.trim());
          acc = '';
        } else {
          acc += tk;
        }
      } else {
        acc += tk;
      }
    }
    if (acc.trim()) out.push(acc.trim());
  }
  return out;
}

export function validateAndCleanRolePhrase(rawRole, { requireRoleNounSuffix = false } = {}) {
  let text = String(rawRole ?? '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/[（(][^）)]*(?:提取自|原始草稿|L\d+|需结合|未显式)[^）)]*[）)]/g, '')
    .replace(/^[\s「『"“'‘【\[]+|[\s」』"”'’】\]：:；;，,。.]+$/g, '')
    .trim();
  if (!text) return '待补充角色';
  if (/^待(?:确认|补充)(?:执行)?角色/.test(text)) return '待补充角色';
  while (!PROTECTED_EXACT_ROLE_RE.test(text) && LEADING_ROLE_PREPOSITION_RE.test(text)) {
    const next = text.replace(LEADING_ROLE_PREPOSITION_RE, '').trim();
    if (next === text) break;
    text = next;
  }
  text = text.replace(/[：:；;，,。.]+$/, '').trim();
  if (PROTECTED_EXACT_ROLE_RE.test(text)) {
    return text;
  }
  const normalizedRaw = String(rawRole ?? '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/[（(][^）)]*(?:提取自|原始草稿|L\d+|需结合|未显式)[^）)]*[）)]/g, '')
    .replace(/^[\s「『"“'‘【\[]+|[\s」』"”'’】\]：:；;，,。.]+$/g, '')
    .trim();
  const fromAsClause = requireRoleNounSuffix || /^作为\s*/.test(normalizedRaw);
  if (
    text.length < 2
    || text.length > 20
    || INVALID_ROLE_FRAGMENT_RE.test(text)
    || (!PROTECTED_EXACT_ROLE_RE.test(text) && INVALID_ROLE_FRAGMENT_RE.test(normalizedRaw.replace(LEADING_ROLE_PREPOSITION_RE, '').trim()))
    || (fromAsClause && !ROLE_NOUN_SUFFIX_RE.test(text))
  ) {
    return '待补充角色';
  }
  return text;
}

export function stripInlineMarkdownForCandidate(rawText) {
  return String(rawText ?? '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const KNOWN_BUSINESS_ROLE_RE = /(?:企业质量与合规负责人|质量与合规负责人|QA\s*负责人|质量复核专员|质量负责人|合规追溯专员|合规专员|调度专员|冷库运营经理|区域调度主管|区域调度员|收货检验员|入库检验员|质量检验员|出库复核员|入库验收员|值班巡检员|库房管理员|冷链司机|承运司机|配送司机|运输司机|货车司机|司机|下游门店|门店店长|门店负责人|门店员工|门店|仓库管理员|仓管员|冷库管理员|运维班组|设备运维|运维人员|值班人员|值班员|检验员|巡检员|复核员|验收员|调度员|质检员|品控员|采购员|供应商|经办人|审批人|负责人|复核人员|复核负责人|复核人|审核员|财务人员|财务|运营人员|运营负责人|客服人员|客服|业务负责人|产品经理|项目负责人|系统管理员|管理员|经理|普通用户|一线员工|班组长|技术负责人|工程师|开发者|[^\u0000-\u007f与和及向由须需应可被将把对给从到在为是或的非不每各按依经报呈并请找同当若让待供即使令如通知执行安排指派上报汇报联系告知协调移交交提交送审批核对确认负责配合协同协助组织督促要求，。；：、（）()【】\[\]\s]{2,4}(?:运营经理|调度主管|追溯专员|复核专员|调度专员|检验员|复核员|验收员|巡检员|调度员|质检员|负责人|管理员|班组长|班组|经理|主管|专员|司机|人员))/g;

export function extractBusinessRolesFromText(sourceText) {
  const text = String(sourceText ?? '');
  if (!text.trim()) return [];
  const found = [];
  const pushRole = (raw, opts = undefined) => {
    const clean = validateAndCleanRolePhrase(raw, opts);
    if (clean === '待补充角色') return;
    if (found.some(existing => existing === clean || existing.includes(clean))) return;
    const shorterIdx = found.findIndex(existing => clean.includes(existing) && existing.length < clean.length);
    if (shorterIdx >= 0) {
      found[shorterIdx] = clean;
      return;
    }
    found.push(clean);
  };
  let inRoleSection = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) {
      inRoleSection = /(?:角色|岗位|职责|相关方|参与方)/.test(line);
      continue;
    }
    if (inRoleSection) {
      const bulletBold = /^\s*(?:[-*+]|\d+[.)])\s*\*\*([^*\n：:]{2,24})\*\*\s*[:：]/.exec(line)
        || /^\s*(?:[-*+]|\d+[.)])\s*([\u4e00-\u9fa5A-Za-z]{2,18})\s*[:：]/.exec(line);
      if (bulletBold && bulletBold[1]) {
        for (const part of splitCompoundRolePhrase(bulletBold[1])) {
          pushRole(part);
        }
      }
    }
    const explicit = /(?:作为\s*|^(?:角色|适用角色|参与角色|相关方|执行角色|操作角色)\s*[:：]\s*)([^，。；\n]{2,32})/.exec(line);
    if (explicit && explicit[1]) {
      const fromAsClause = /^作为\s*/.test(explicit[0]);
      for (const part of splitCompoundRolePhrase(explicit[1])) {
        pushRole(part, fromAsClause ? { requireRoleNounSuffix: true } : undefined);
      }
    }
    // 先按标点切句，再仅对两侧均为独立岗位名的「与 / 和 / 及」拆分，既保留「企业质量与合规负责人」又杜绝「核员与承运司机」
    for (const seg of line.split(/[，。；：、/／（）()【】\[\]\s]+/)) {
      if (!seg || seg.length < 2) continue;
      for (const subSeg of splitCompoundRolePhrase(seg)) {
        const knownMatches = subSeg.match(KNOWN_BUSINESS_ROLE_RE);
        if (knownMatches) {
          for (const m of knownMatches) {
            pushRole(m);
          }
        }
      }
    }
  }
  return found.slice(0, 16);
}
