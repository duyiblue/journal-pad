/**
 * 精确（字面量）检索。不分词、不模糊匹配：输入什么就找什么。
 * 跨文章检索（主进程）与文内查找（渲染进程）共用这里的匹配规则，
 * 这样“搜索结果里的第 N 处”和“编辑器里的第 N 处”永远是同一处。
 */

import { LEAF_PLACEHOLDER } from './text';

export interface SearchOptions {
  /** 区分大小写（默认不区分）。 */
  caseSensitive?: boolean;
  /**
   * 全字匹配：只对西文单词有意义——“art” 不会匹配 “party”。
   * 中文没有词边界，所以中日韩文字两侧不做限制。
   */
  wholeWord?: boolean;
}

/**
 * 检索词最长这么多个字符：两个输入框（在所有文章里搜、文内查找）只收这么长。再长的只会是程序填进来的，一概当作找不到，
 * 不截短了去找（列表里搜到的、点开之后文内标出来的就不是同一句了）；几万个字的词也编不成正则。
 */
export const MAX_QUERY_LENGTH = 500;

const WORD_CHAR = '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Nd}_]';
const WORD_CHAR_RE = new RegExp(`^${WORD_CHAR}$`, 'u');

function firstCodePoint(s: string): string {
  return String.fromCodePoint(s.codePointAt(0)!);
}

function lastCodePoint(s: string): string {
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xdc00 && last <= 0xdfff && s.length >= 2) return s.slice(-2);
  return s.slice(-1);
}

/** 把查询编译成全局正则；空的、太长的（见 MAX_QUERY_LENGTH）返回 null。 */
export function compileQuery(query: string, opts: SearchOptions = {}): RegExp | null {
  if (typeof query !== 'string' || query.length === 0 || query.length > MAX_QUERY_LENGTH) return null;
  // Unicode 模式下只能转义语法字符。
  let src = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (opts.wholeWord) {
    if (WORD_CHAR_RE.test(firstCodePoint(query))) src = `(?<!${WORD_CHAR})${src}`;
    if (WORD_CHAR_RE.test(lastCodePoint(query))) src = `${src}(?!${WORD_CHAR})`;
  }
  return new RegExp(src, opts.caseSensitive ? 'gu' : 'giu');
}

export type Range = [start: number, end: number];

/** 返回所有不重叠的匹配区间。 */
export function findAll(text: string, re: RegExp, limit = Number.POSITIVE_INFINITY): Range[] {
  const out: Range[] = [];
  if (!text) return out;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while (out.length < limit && (m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    out.push([m.index, m.index + m[0].length]);
  }
  re.lastIndex = 0;
  return out;
}

export function countMatches(text: string, re: RegExp, cap = Number.POSITIVE_INFINITY): number {
  if (!text) return 0;
  re.lastIndex = 0;
  let n = 0;
  while (n < cap && re.test(text)) n++;
  re.lastIndex = 0;
  return n;
}

export function firstMatch(text: string, re: RegExp): Range | null {
  if (!text) return null;
  re.lastIndex = 0;
  const m = re.exec(text);
  re.lastIndex = 0;
  return m && m[0].length > 0 ? [m.index, m.index + m[0].length] : null;
}

export interface Snippet {
  /** 匹配处前后的一小段文字（不跨行）。 */
  text: string;
  /** 匹配在 text 里的位置。 */
  range: Range;
}

/** 以匹配为中心截取上下文，用于结果列表。 */
export function makeSnippet(text: string, range: Range, before = 18, after = 42): Snippet {
  const [start, end] = range;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = text.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = text.length;

  let from = Math.max(lineStart, start - before);
  let to = Math.min(lineEnd, end + after);
  // 不要从代理对中间切开。
  if (from > lineStart && isLowSurrogate(text.charCodeAt(from))) from--;
  if (to < lineEnd && isLowSurrogate(text.charCodeAt(to))) to++;

  const prefix = from > lineStart ? '…' : '';
  const suffix = to < lineEnd ? '…' : '';
  const body = text.slice(from, to);
  const leadingTrim = prefix ? 0 : Math.min(body.length - body.trimStart().length, start - from);
  // 行内对象（引用）的占位符画不出来：换成一个空格（一个字符换一个字符，匹配的位置不变）。
  const visible = body.slice(leadingTrim).replaceAll(LEAF_PLACEHOLDER, ' ');
  const offset = prefix.length + (start - from - leadingTrim);
  return {
    text: prefix + visible + suffix,
    range: [offset, offset + (end - start)],
  };
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
