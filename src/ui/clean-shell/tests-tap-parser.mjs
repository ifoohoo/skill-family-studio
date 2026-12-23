// @requirement REQ-STUDIO-025
// @feature STU026
// @scenario S-031
// @design design-studio-ui-architecture
// 纯前端同构 TAP v13 与测试输出流增量解析器（零 Node 依赖，支持嵌套 suite、失败诊断与实时进度）

import { t } from '../../i18n.mjs';
const STUDIO_WRAPPER_RE = /^\[(?:启动|完成|已停止|错误|断线重连|连接中断|studio-test-runner)\b/;
const TAP_VERSION_RE = /^\s*TAP version \d+\s*$/i;
const TAP_PLAN_RE = /^\s*\d+\.\.\d+(?:\s+#.*)?\s*$/;
const TAP_SUBTEST_RE = /^(\s*)#\s*Subtest:\s*(.+?)\s*$/;
const TAP_CASE_RE = /^(\s*)(not\s+ok|ok)\s+(\d+)\s*(?:-\s*)?(.*?)\s*$/i;
const TAP_DIRECTIVE_RE = /^(.*?)\s+#\s*(SKIP|TODO)(?:\s+(.*))?$/i;
const TAP_FOOTER_RE = /^#\s*(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+([\d.]+)\s*$/i;
const FALLBACK_PASS_RE = /^(?:[✔✓]|PASS\b)\s+(.+?)(?:\s+\(([\d.]+\s*(?:ms|s))\))?\s*$/i;
const FALLBACK_FAIL_RE = /^(?:[✖✗]|FAIL\b)\s+(.+?)(?:\s+\(([\d.]+\s*(?:ms|s))\))?\s*$/i;

function unquoteYamlScalar(raw) {
  const s = String(raw ?? '').trim();
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return s.slice(1, -1);
  }
  return s;
}

function formatNestedYamlSummary(lines) {
  const cleaned = (Array.isArray(lines) ? lines : [])
    .map(l => String(l || '').trim())
    .filter(Boolean);
  if (cleaned.length === 0) return '';
  if (cleaned.length === 1) return cleaned[0];
  const isAllKv = cleaned.every(l => /^[A-Za-z0-9_.'"-]+\s*:/.test(l));
  const preview = cleaned.slice(0, 3).join(isAllKv ? ', ' : ' / ');
  const suffix = cleaned.length > 3 ? ' …' : '';
  return isAllKv ? `{ ${preview}${suffix} }` : `${preview}${suffix}`;
}

function finalizeYamlBlock(item, yamlLines) {
  if (!item || !Array.isArray(yamlLines) || yamlLines.length === 0) return;
  const parsed = {};
  let blockKey = null;
  let blockBaseIndent = 0;
  let blockBuf = [];
  let nestedKey = null;
  let nestedBaseIndent = 0;
  let nestedBuf = [];

  const flushBlock = () => {
    if (!blockKey) return;
    parsed[blockKey] = blockBuf.join('\n').trim();
    blockKey = null;
    blockBaseIndent = 0;
    blockBuf = [];
  };

  const flushNested = () => {
    if (!nestedKey) return;
    const summary = formatNestedYamlSummary(nestedBuf);
    if (summary) parsed[nestedKey] = summary;
    nestedKey = null;
    nestedBaseIndent = 0;
    nestedBuf = [];
  };

  for (const rawLine of yamlLines) {
    const indent = (rawLine.match(/^(\s*)/)?.[1] || '').length;
    if (blockKey !== null) {
      if (rawLine.trim() === '' || indent > blockBaseIndent) {
        blockBuf.push(indent > blockBaseIndent ? rawLine.slice(blockBaseIndent + 2) : '');
        continue;
      }
      flushBlock();
    }
    if (nestedKey !== null) {
      if (rawLine.trim() === '' || indent > nestedBaseIndent) {
        nestedBuf.push(rawLine);
        continue;
      }
      flushNested();
    }
    const kv = /^\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(rawLine);
    if (!kv) continue;
    const key = kv[1];
    const rawVal = (kv[2] ?? '').trim();
    if (rawVal === '|-' || rawVal === '|') {
      blockKey = key;
      blockBaseIndent = indent;
      blockBuf = [];
    } else if (rawVal === '') {
      nestedKey = key;
      nestedBaseIndent = indent;
      nestedBuf = [];
    } else {
      const unquoted = unquoteYamlScalar(rawVal);
      parsed[key] = unquoted === '' && (rawVal === "''" || rawVal === '""') ? t('tests.text_ui_3318') : unquoted;
    }
  }
  flushBlock();
  flushNested();

  if (parsed.duration_ms !== undefined) {
    const d = Number(parsed.duration_ms);
    if (Number.isFinite(d)) item.durationMs = d;
  }
  if (parsed.type) item.type = String(parsed.type).trim().toLowerCase();
  if (parsed.failureType) item.failureType = String(parsed.failureType).trim();
  if (parsed.code) item.errorCode = String(parsed.code).trim();
  if (parsed.operator) item.operator = String(parsed.operator).trim();
  if (parsed.expected !== undefined) item.expected = String(parsed.expected);
  if (parsed.actual !== undefined) item.actual = String(parsed.actual);
  if (parsed.location) item.location = String(parsed.location).trim();
  if (parsed.error) {
    item.errorSummary = String(parsed.error)
      .split(/\r?\n/)
      .map(l => l.trimEnd())
      .filter(Boolean)
      .slice(0, 6)
      .join('\n');
  }
  if (parsed.stack) {
    const firstFrame = String(parsed.stack)
      .split(/\r?\n/)
      .map(l => l.trim())
      .find(Boolean);
    if (firstFrame) item.stackTop = firstFrame;
  }
}

export function parseTestRunOutput(consoleLogs, meta = {}) {
  const {
    runStatus = 'idle',
    exitCode = null,
    durationMs = null,
  } = meta || {};
  const isRunning = runStatus === 'running';
  const joined = Array.isArray(consoleLogs) ? consoleLogs.join('') : String(consoleLogs ?? '');
  const allLines = joined.split(/\r?\n/);

  const rawContentLines = [];
  const stderrLines = [];
  const rawTapItems = [];
  const subtestStack = new Map();
  const openSubtests = [];

  const footerSum = {
    hasFooter: false,
    tests: 0,
    suites: 0,
    pass: 0,
    fail: 0,
    cancelled: 0,
    skipped: 0,
    todo: 0,
    durationMs: null,
  };
  let curFooter = null;
  const commitFooter = () => {
    if (!curFooter) return;
    footerSum.hasFooter = true;
    footerSum.tests += curFooter.tests ?? 0;
    footerSum.suites += curFooter.suites ?? 0;
    footerSum.pass += curFooter.pass ?? 0;
    footerSum.fail += curFooter.fail ?? 0;
    footerSum.cancelled += curFooter.cancelled ?? 0;
    footerSum.skipped += curFooter.skipped ?? 0;
    footerSum.todo += curFooter.todo ?? 0;
    if (curFooter.durationMs !== null) {
      footerSum.durationMs = (footerSum.durationMs ?? 0) + curFooter.durationMs;
    }
    curFooter = null;
  };

  let inYamlForItem = null;
  let yamlBaseIndent = -1;
  let yamlLines = [];
  let latestMeaningfulLine = '';

  for (const rawLine of allLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      if (inYamlForItem) yamlLines.push(rawLine);
      continue;
    }

    if (STUDIO_WRAPPER_RE.test(trimmed)) {
      continue;
    }

    rawContentLines.push(rawLine);

    if (trimmed.startsWith('[stderr] ')) {
      const errTxt = trimmed.slice('[stderr] '.length).trim();
      if (errTxt && !STUDIO_WRAPPER_RE.test(errTxt)) {
        stderrLines.push(errTxt);
        latestMeaningfulLine = errTxt;
      }
      continue;
    }

    if (inYamlForItem) {
      const indent = (rawLine.match(/^(\s*)/)?.[1] || '').length;
      const isTopLevelRecovery = indent <= yamlBaseIndent && (
        TAP_CASE_RE.test(rawLine)
        || TAP_SUBTEST_RE.test(rawLine)
        || TAP_PLAN_RE.test(rawLine)
        || TAP_FOOTER_RE.test(trimmed)
        || TAP_VERSION_RE.test(rawLine)
      );
      if (trimmed === '...' && indent <= yamlBaseIndent) {
        finalizeYamlBlock(inYamlForItem, yamlLines);
        inYamlForItem = null;
        yamlBaseIndent = -1;
        yamlLines = [];
        continue;
      }
      if (!isTopLevelRecovery && indent >= yamlBaseIndent) {
        yamlLines.push(rawLine);
        continue;
      }
      finalizeYamlBlock(inYamlForItem, yamlLines);
      inYamlForItem = null;
      yamlBaseIndent = -1;
      yamlLines = [];
    }

    if (rawTapItems.length > 0 && trimmed === '---') {
      const last = rawTapItems[rawTapItems.length - 1];
      const indent = (rawLine.match(/^(\s*)/)?.[1] || '').length;
      if (indent >= last.indent) {
        inYamlForItem = last;
        yamlBaseIndent = indent;
        yamlLines = [];
        continue;
      }
    }

    const subM = TAP_SUBTEST_RE.exec(rawLine);
    if (subM) {
      const indent = subM[1].length;
      const name = subM[2].trim();
      subtestStack.set(indent, name);
      for (const k of [...subtestStack.keys()]) {
        if (k > indent) subtestStack.delete(k);
      }
      openSubtests.push({ indent, name });
      latestMeaningfulLine = name;
      continue;
    }

    const footM = TAP_FOOTER_RE.exec(trimmed);
    if (footM) {
      const key = footM[1].toLowerCase();
      const val = Number(footM[2]);
      if (key === 'tests') {
        commitFooter();
        curFooter = { tests: 0, suites: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, durationMs: null };
      } else if (!curFooter) {
        curFooter = { tests: 0, suites: 0, pass: 0, fail: 0, cancelled: 0, skipped: 0, todo: 0, durationMs: null };
      }
      if (key === 'duration_ms') {
        curFooter.durationMs = Number.isFinite(val) ? val : null;
      } else if (Number.isFinite(val)) {
        curFooter[key] = val;
      }
      continue;
    }

    const caseM = TAP_CASE_RE.exec(rawLine);
    if (caseM) {
      const indent = caseM[1].length;
      const isOk = !/^not\s+ok$/i.test(caseM[2]);
      const seqNum = Number(caseM[3]);
      let rawTitle = (caseM[4] || '').trim();
      let directiveKind = null;
      let skipReason = '';
      const dirM = TAP_DIRECTIVE_RE.exec(rawTitle);
      if (dirM) {
        rawTitle = dirM[1].trim();
        directiveKind = dirM[2].toUpperCase();
        skipReason = (dirM[3] || '').trim();
      }
      if (!rawTitle) {
        rawTitle = subtestStack.get(indent) || t('tests.tests_case_seqnum', { seq_num: seqNum });
      }

      // 寻找所属外层 suite 名称（严格小于当前 indent 的最近一级 Subtest）
      let suiteName = '';
      for (const [sIndent, sName] of [...subtestStack.entries()].sort((a, b) => b[0] - a[0])) {
        if (sIndent < indent) {
          suiteName = sName;
          break;
        }
      }

      // 将对应的活跃 subtest 弹栈
      for (let idx = openSubtests.length - 1; idx >= 0; idx -= 1) {
        if (openSubtests[idx].indent === indent && openSubtests[idx].name === rawTitle) {
          openSubtests.splice(idx, 1);
          break;
        }
      }

      let status = isOk ? 'passed' : 'failed';
      if (directiveKind === 'SKIP') status = 'skipped';
      else if (directiveKind === 'TODO') status = 'todo';

      const item = {
        id: `tap-${rawTapItems.length + 1}`,
        seq: seqNum,
        indent,
        status,
        title: rawTitle,
        suiteName,
        durationMs: null,
        type: 'test',
        skipReason,
        failureType: '',
        errorCode: '',
        errorSummary: '',
        expected: undefined,
        actual: undefined,
        operator: '',
        location: '',
        stackTop: '',
      };
      rawTapItems.push(item);
      latestMeaningfulLine = rawTitle;
      continue;
    }

    if (!TAP_VERSION_RE.test(rawLine) && !TAP_PLAN_RE.test(rawLine)) {
      latestMeaningfulLine = trimmed;
    }
  }

  if (inYamlForItem && yamlLines.length > 0) {
    finalizeYamlBlock(inYamlForItem, yamlLines);
  }
  commitFooter();

  // 折叠自带子测试的外层 suite 行，避免同一个 suite 既算作分组又被当成一条测试用例重复计数
  const leafItems = [];
  for (let i = 0; i < rawTapItems.length; i += 1) {
    const cur = rawTapItems[i];
    if (cur.type === 'suite') {
      let hasChildCases = false;
      for (let j = i - 1; j >= 0; j -= 1) {
        if (rawTapItems[j].indent > cur.indent) {
          hasChildCases = true;
          break;
        }
        if (rawTapItems[j].indent <= cur.indent) break;
      }
      if (hasChildCases) {
        continue;
      }
    }
    leafItems.push(cur);
  }

  // 非 TAP 输出兜底识别（如自定义脚本的 ✔/✖ 或 PASS/FAIL 行）
  if (leafItems.length === 0) {
    for (const ln of rawContentLines) {
      const trimmed = ln.trim();
      const pm = FALLBACK_PASS_RE.exec(trimmed);
      if (pm) {
        leafItems.push({
          id: `txt-${leafItems.length + 1}`,
          seq: leafItems.length + 1,
          indent: 0,
          status: 'passed',
          title: pm[1].trim(),
          suiteName: '',
          durationMs: null,
          type: 'test',
          skipReason: '',
          errorSummary: '',
        });
        continue;
      }
      const fm = FALLBACK_FAIL_RE.exec(trimmed);
      if (fm) {
        leafItems.push({
          id: `txt-${leafItems.length + 1}`,
          seq: leafItems.length + 1,
          indent: 0,
          status: 'failed',
          title: fm[1].trim(),
          suiteName: '',
          durationMs: null,
          type: 'test',
          skipReason: '',
          errorSummary: '',
        });
      }
    }
  }

  const passedFromItems = leafItems.filter(x => x.status === 'passed').length;
  const failedFromItems = leafItems.filter(x => x.status === 'failed').length;
  const skippedFromItems = leafItems.filter(x => x.status === 'skipped' || x.status === 'todo').length;

  const hasTap = rawTapItems.length > 0 || footerSum.hasFooter;
  const useFooterCounts = !isRunning && footerSum.hasFooter && footerSum.tests > 0;
  const total = useFooterCounts ? footerSum.tests : leafItems.length;
  const passed = useFooterCounts ? footerSum.pass : passedFromItems;
  const failed = useFooterCounts ? (footerSum.fail + footerSum.cancelled) : failedFromItems;
  const skipped = useFooterCounts ? (footerSum.skipped + footerSum.todo) : skippedFromItems;
  const effectiveDurationMs = Number.isFinite(Number(durationMs)) && Number(durationMs) > 0
    ? Number(durationMs)
    : (footerSum.durationMs ?? null);

  const failedItems = leafItems.filter(x => x.status === 'failed');
  const currentSubtest = isRunning && openSubtests.length > 0
    ? openSubtests[openSubtests.length - 1].name
    : '';

  const stderrHighlights = [];
  for (const s of stderrLines) {
    if (!stderrHighlights.includes(s)) stderrHighlights.push(s);
    if (stderrHighlights.length >= 6) break;
  }
  if (stderrHighlights.length === 0 && runStatus === 'failed' && failedItems.length === 0) {
    for (const ln of rawContentLines) {
      const lineText = ln.trim();
      if (
        /(?:Error:|AssertionError|ERR_|SyntaxError|TypeError|ReferenceError|Exception|\bfailed\b)/i.test(lineText)
        && !/\b0\s+(?:fail(?:ed|ures?)|errors?)\b/i.test(lineText)
      ) {
        if (!stderrHighlights.includes(lineText)) stderrHighlights.push(lineText);
        if (stderrHighlights.length >= 6) break;
      }
    }
  }

  return {
    hasTap,
    isRunning,
    exitCode,
    summary: {
      total,
      passed,
      failed,
      skipped,
      cancelled: footerSum.cancelled,
      todo: footerSum.todo,
      suites: footerSum.suites,
      durationMs: effectiveDurationMs,
    },
    items: leafItems,
    failedItems,
    currentSubtest,
    stderrHighlights,
    latestLine: latestMeaningfulLine,
    rawLineCount: rawContentLines.length,
  };
}
