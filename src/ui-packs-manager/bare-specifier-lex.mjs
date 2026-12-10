// @requirement REQ-STUDIO-016
// @feature STU019
// @scenario S-024

// 门禁 3：零裸模块说明符静态扫检（单趟全状态 ECMAScript 词法扫描，支持嵌套模板 ${...} 与控制流正则）

import { posix } from 'node:path';
import { UI_PACK_ERROR_CODES, makePackError } from './core.mjs';

function validateModuleSpecifier(specifier, fileRelPath, distPrefix = 'dist') {
  const spec = String(specifier ?? '').trim();
  if (!spec || spec.includes('\0') || spec.includes('\\')) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
      `${fileRelPath} 包含非法模块说明符：${spec}`,
      422,
    );
  }
  if (/^(?:https?:)?\/\//i.test(spec)) {
    throw makePackError(
      UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
      `${fileRelPath} 严禁引用外网模块说明符：${spec}`,
      422,
    );
  }
  if (spec.startsWith('/assets/vendor/')) {
    if (spec.split('/').includes('..')) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
        `${fileRelPath} 的 /assets/vendor/ 引用包含越界段：${spec}`,
        422,
      );
    }
    return;
  }
  if (spec.startsWith('./') || spec.startsWith('../')) {
    const fileDir = posix.dirname(fileRelPath.replace(/\\/g, '/'));
    const resolvedPosix = posix.normalize(posix.join(fileDir, spec));
    const cleanDist = distPrefix.replace(/^\/+|\/+$/g, '');
    if (resolvedPosix !== cleanDist && !resolvedPosix.startsWith(`${cleanDist}/`)) {
      throw makePackError(
        UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
        `${fileRelPath} 相对导入越出 ${cleanDist}/ 边界：${spec} -> ${resolvedPosix}`,
        422,
      );
    }
    return;
  }
  throw makePackError(
    UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
    `${fileRelPath} 包含未预构建的裸模块说明符 "${spec}"（无 Bundler 浏览器运行态仅允许 ./、受容 ../ 或 /assets/vendor/）。`,
    422,
  );
}

const REGEX_PRECEDING_PUNCTS = new Set([
  '=', '(', '[', ',', ':', ';', '!', '&', '|', '?', '{', '}', '+', '-', '*', '/', '%', '~', '^', '<', '>',
]);
const REGEX_PRECEDING_IDENTS = new Set([
  'return', 'throw', 'case', 'typeof', 'void', 'delete', 'await', 'yield', 'in', 'of', 'instanceof', 'new', 'else', 'do',
]);
const CONTROL_HEADER_IDENTS = new Set(['if', 'while', 'for', 'with']);

function decodeUnicodeIdentEscapes(rawIdent) {
  let hasEscape = false;
  const decoded = rawIdent.replace(/\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g, (_, braced, fixed) => {
    hasEscape = true;
    const cp = Number.parseInt(braced || fixed, 16);
    if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) return '';
    return String.fromCodePoint(cp);
  });
  return { decoded, hasEscape };
}

function lexEsmModuleSource(source, fileRelPath = 'dist/index.mjs') {
  const src = String(source ?? '');
  const n = src.length;
  const tokens = [];
  const literalTexts = [];
  const parenStack = [];
  const tplBraceStack = [];
  let braceDepth = 0;
  let inTemplateText = false;
  let i = 0;

  const canStartRegex = () => {
    const prev = tokens[tokens.length - 1];
    if (!prev) return true;
    if (prev.kind === 'tpl_expr_start') return true;
    if (prev.kind === 'punct') {
      if (prev.value === ')') return Boolean(prev.afterControlHeader);
      if (prev.value === '++' || prev.value === '--') return false;
      return REGEX_PRECEDING_PUNCTS.has(prev.value);
    }
    if (prev.kind === 'ident') {
      const prev2 = tokens[tokens.length - 2];
      if (prev2?.kind === 'punct' && prev2.value === '.') return false;
      return REGEX_PRECEDING_IDENTS.has(prev.value);
    }
    return false;
  };

  while (i < n || inTemplateText) {
    if (inTemplateText) {
      let chunk = '';
      let closedOrPaused = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          chunk += c + src[i + 1];
          i += 2;
          continue;
        }
        if (c === '`') {
          literalTexts.push(chunk);
          tokens.push({ kind: 'tpl_end' });
          i += 1;
          inTemplateText = false;
          closedOrPaused = true;
          break;
        }
        if (c === '$' && src[i + 1] === '{') {
          literalTexts.push(chunk);
          tokens.push({ kind: 'tpl_expr_start' });
          tplBraceStack.push(braceDepth);
          i += 2;
          inTemplateText = false;
          closedOrPaused = true;
          break;
        }
        chunk += c;
        i += 1;
      }
      if (!closedOrPaused) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的模板字符串字面量`,
          422,
        );
      }
      continue;
    }

    const ch = src[i];
    if (
      ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
      ch === '\f' || ch === '\v' || ch === '\uFEFF' || ch === '\u2028' || ch === '\u2029'
    ) {
      i += 1;
      continue;
    }

    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n' && src[i] !== '\r' && src[i] !== '\u2028' && src[i] !== '\u2029') {
        i += 1;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let closedComment = false;
      while (i < n) {
        if (src[i] === '*' && src[i + 1] === '/') {
          i += 2;
          closedComment = true;
          break;
        }
        i += 1;
      }
      if (!closedComment) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的多行块注释`,
          422,
        );
      }
      continue;
    }

    if (ch === '\'' || ch === '"') {
      const quote = ch;
      i += 1;
      let val = '';
      let closedStr = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          val += src[i + 1];
          i += 2;
          continue;
        }
        if (c === '\n' || c === '\r') break;
        if (c === quote) {
          i += 1;
          closedStr = true;
          break;
        }
        val += c;
        i += 1;
      }
      if (!closedStr) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的字符串字面量`,
          422,
        );
      }
      literalTexts.push(val);
      tokens.push({ kind: 'str', quote, value: val });
      continue;
    }

    if (ch === '`') {
      tokens.push({ kind: 'tpl_start' });
      i += 1;
      inTemplateText = true;
      continue;
    }

    if (ch === '{') {
      braceDepth += 1;
      tokens.push({ kind: 'punct', value: '{' });
      i += 1;
      continue;
    }

    if (ch === '}') {
      if (tplBraceStack.length > 0 && braceDepth === tplBraceStack[tplBraceStack.length - 1]) {
        tplBraceStack.pop();
        tokens.push({ kind: 'tpl_expr_end' });
        i += 1;
        inTemplateText = true;
        continue;
      }
      if (braceDepth > 0) braceDepth -= 1;
      tokens.push({ kind: 'punct', value: '}' });
      i += 1;
      continue;
    }

    if (ch === '(') {
      const prev = tokens[tokens.length - 1];
      const prev2 = tokens[tokens.length - 2];
      const prev3 = tokens[tokens.length - 3];
      const isDirectControl =
        prev?.kind === 'ident' &&
        !(prev2?.kind === 'punct' && prev2.value === '.') &&
        CONTROL_HEADER_IDENTS.has(prev.value);
      const isForAwait =
        prev?.kind === 'ident' &&
        prev.value === 'await' &&
        prev2?.kind === 'ident' &&
        prev2.value === 'for' &&
        !(prev3?.kind === 'punct' && prev3.value === '.');
      parenStack.push({ isControlHeader: Boolean(isDirectControl || isForAwait) });
      tokens.push({ kind: 'punct', value: '(' });
      i += 1;
      continue;
    }

    if (ch === ')') {
      const top = parenStack.pop();
      tokens.push({ kind: 'punct', value: ')', afterControlHeader: Boolean(top?.isControlHeader) });
      i += 1;
      continue;
    }

    if (ch === '/' && canStartRegex()) {
      i += 1;
      let inClass = false;
      let closedRegex = false;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          if (src[i + 1] === '\n' || src[i + 1] === '\r') break;
          i += 2;
          continue;
        }
        if (c === '\n' || c === '\r') break;
        if (c === '[') inClass = true;
        else if (c === ']' && inClass) inClass = false;
        else if (c === '/' && !inClass) {
          i += 1;
          while (i < n && /[a-z]/i.test(src[i])) i += 1;
          closedRegex = true;
          break;
        }
        i += 1;
      }
      if (!closedRegex) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未闭合的正则表达式字面量`,
          422,
        );
      }
      tokens.push({ kind: 'regex' });
      continue;
    }

    if (
      (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      ch === '_' ||
      ch === '$' ||
      (ch === '\\' && next === 'u')
    ) {
      let end = i;
      while (end < n) {
        const c = src[end];
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '$') {
          end += 1;
        } else if (c === '\\' && src[end + 1] === 'u') {
          if (src[end + 2] === '{') {
            const closeIdx = src.indexOf('}', end + 3);
            if (closeIdx === -1) break;
            end = closeIdx + 1;
          } else {
            end += 6;
          }
        } else {
          break;
        }
      }
      const rawIdent = src.slice(i, end);
      const { decoded, hasEscape } = decodeUnicodeIdentEscapes(rawIdent);
      if (hasEscape && (decoded === 'import' || decoded === 'export')) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 禁止使用 Unicode 转义混淆 import/export 关键字`,
          422,
        );
      }
      tokens.push({ kind: 'ident', value: decoded });
      i = Math.max(end, i + 1);
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      let end = i + 1;
      while (end < n && /[0-9a-zA-Z_.]/.test(src[end])) end += 1;
      tokens.push({ kind: 'num', value: src.slice(i, end) });
      i = end;
      continue;
    }

    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      tokens.push({ kind: 'punct', value: ch + ch });
      i += 2;
      continue;
    }

    tokens.push({ kind: 'punct', value: ch });
    i += 1;
  }

  return { tokens, literalTexts };
}

/**
 * 静态扫描 ESM 源码中的单行/跨行/模板插值内 import / export ... from / dynamic import()，阻断裸模块与外网 CDN 引用。
 */
export function assertZeroBareSpecifiers(codeText, fileRelPath = 'dist/index.mjs', distPrefix = 'dist') {
  const { tokens, literalTexts } = lexEsmModuleSource(codeText, fileRelPath);

  for (const lit of literalTexts) {
    const externalUrlMatch = lit.match(/https?:\/\/[^\s'"`)]+/gi);
    if (externalUrlMatch) {
      for (const urlHit of externalUrlMatch) {
        if (/^http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)\b/i.test(urlHit)) continue;
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 严禁包含外网 HTTP(S) 引用：${urlHit}`,
          422,
        );
      }
    }
  }

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind !== 'ident') continue;
    const prev = tokens[i - 1];
    if (prev?.kind === 'punct' && prev.value === '.') continue;

    if (tok.value === 'import') {
      const next = tokens[i + 1];
      if (!next) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含未完整的 import 语句`,
          422,
        );
      }
      if (next.kind === 'punct' && next.value === '.') continue;

      if (next.kind === 'punct' && next.value === '(') {
        let depth = 1;
        let j = i + 2;
        const inner = [];
        while (j < tokens.length && depth > 0) {
          const t = tokens[j];
          if (t.kind === 'punct' && t.value === '(') depth += 1;
          else if (t.kind === 'punct' && t.value === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
          inner.push(t);
          j += 1;
        }
        if (depth === 0 && inner.length === 1 && inner[0].kind === 'str') {
          validateModuleSpecifier(inner[0].value, fileRelPath, distPrefix);
        } else {
          throw makePackError(
            UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
            `${fileRelPath} 禁止动态拼接、模板或非常量字面量 import()`,
            422,
          );
        }
        i = j;
        continue;
      }

      if (next.kind === 'str') {
        validateModuleSpecifier(next.value, fileRelPath, distPrefix);
        i += 1;
        continue;
      }

      let braceDepth = 0;
      let j = i + 1;
      let validatedFrom = false;
      while (j < tokens.length) {
        const t = tokens[j];
        if (t.kind === 'punct' && t.value === '{') braceDepth += 1;
        else if (t.kind === 'punct' && t.value === '}') {
          if (braceDepth > 0) braceDepth -= 1;
          else break;
        } else if (braceDepth === 0 && t.kind === 'punct' && t.value === ';') {
          break;
        } else if (braceDepth === 0 && t.kind === 'ident' && t.value === 'from') {
          const specTok = tokens[j + 1];
          if (specTok?.kind === 'str') {
            validateModuleSpecifier(specTok.value, fileRelPath, distPrefix);
            validatedFrom = true;
            j += 1;
          } else {
            throw makePackError(
              UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
              `${fileRelPath} 包含无效的 import ... from 目标`,
              422,
            );
          }
          break;
        }
        j += 1;
      }
      if (!validatedFrom) {
        throw makePackError(
          UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
          `${fileRelPath} 包含无法验证来源的畸形 import 声明`,
          422,
        );
      }
      i = j;
    } else if (tok.value === 'export') {
      let j = i + 1;
      if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'type') j += 1;
      const head = tokens[j];
      if (!head) continue;

      if (head.kind === 'punct' && head.value === '*') {
        j += 1;
        if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'as') j += 2;
        if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'from') {
          const specTok = tokens[j + 1];
          if (specTok?.kind === 'str') {
            validateModuleSpecifier(specTok.value, fileRelPath, distPrefix);
          } else {
            throw makePackError(
              UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
              `${fileRelPath} 包含无效的 export * from 目标`,
              422,
            );
          }
        } else {
          throw makePackError(
            UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
            `${fileRelPath} 包含缺少 from 子句的畸形 export * 声明`,
            422,
          );
        }
      } else if (head.kind === 'punct' && head.value === '{') {
        let braceDepth = 1;
        j += 1;
        while (j < tokens.length && braceDepth > 0) {
          if (tokens[j].kind === 'punct' && tokens[j].value === '{') braceDepth += 1;
          else if (tokens[j].kind === 'punct' && tokens[j].value === '}') braceDepth -= 1;
          j += 1;
        }
        if (tokens[j]?.kind === 'ident' && tokens[j]?.value === 'from') {
          const specTok = tokens[j + 1];
          if (specTok?.kind === 'str') {
            validateModuleSpecifier(specTok.value, fileRelPath, distPrefix);
          } else {
            throw makePackError(
              UI_PACK_ERROR_CODES.UI_PACK_BARE_SPECIFIER_FORBIDDEN,
              `${fileRelPath} 包含无效的 export { ... } from 目标`,
              422,
            );
          }
        }
      }
    }
  }

  return true;
}
