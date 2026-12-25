/**
 * “正文里的一段话”：按正文的纯文字记下它，以后再把它找回来。引用（citation.ts）和批注（notes.ts）都靠它。
 *
 * 记下的是那段话本身，和它前后紧挨着的几个字：正文里有好几处一样的话时，靠前后文认出是哪一处。
 */

import type { Node as PMNode } from '@tiptap/pm/model';
import { countText, isSpace, LEAF_PLACEHOLDER } from '../../../shared/text';

/** 一段话，连同它前后紧挨着的几个字。 */
export interface Passage {
  quote: string;
  before: string;
  after: string;
}

/** 文档里的一段范围。 */
export interface DocRange {
  from: number;
  to: number;
}

/** 正文的纯文字，以及每个字符在文档里的位置。 */
export interface FlatText {
  text: string;
  at: number[];
}

/** 纯文字里的一段：第几个字符到第几个字符（不含）。 */
export type Span = [start: number, end: number];

/** 引用里的一段话最多记这么长（再长也只记开头这些：够认出它在哪儿，跳过去时标出的也是这一截）。 */
const MAX_QUOTE = 1000;
/** 前后各记这么多个字符。 */
const CONTEXT = 24;
/** 一段话本身有这么多字，光凭它就能断定“就是当初那一处”（见 findAgain）。 */
const SURE_WORDS = 10;

/**
 * 把正文拼成一个字符串，规则和 shared/text.ts 的 docToText 一样（一个文本块一行，硬换行也是换行，
 * 别的行内节点占一个占位符，图片这样的块级叶子节点自成一行、只有一个占位符）；
 * at[i] 是第 i 个字符在文档里的位置（换行符记在它后面那个文本块的开头）。
 */
export function flatten(doc: PMNode): FlatText {
  let text = '';
  const at: number[] = [];
  let first = true;
  doc.descendants((node, pos) => {
    const blockLeaf = node.isBlock && node.isLeaf;
    if (!node.isTextblock && !blockLeaf) return true;
    if (!first) {
      text += '\n';
      at.push(pos);
    }
    first = false;
    if (blockLeaf) {
      at.push(pos);
      text += LEAF_PLACEHOLDER;
      return false;
    }
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        const s = child.text ?? '';
        for (let i = 0; i < s.length; i++) at.push(start + i);
        text += s;
      } else {
        at.push(start);
        text += child.type.name === 'hardBreak' ? '\n' : LEAF_PLACEHOLDER;
      }
    });
    return false;
  });
  return { text, at };
}

/** 位置在 pos 或者它后面的第一个字符，是第几个。 */
function indexAt(at: readonly number[], pos: number): number {
  let lo = 0;
  let hi = at.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at[mid]! < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 文档里 from 到 to 这一截是纯文字里的哪一段，两头的空白（isBlank 说了算）不要；里面什么都没有就是 null。 */
export function spanOf({ text, at }: FlatText, from: number, to: number, isBlank: (code: number) => boolean): Span | null {
  let start = indexAt(at, from);
  let end = indexAt(at, to);
  while (start < end && isBlank(text.charCodeAt(start))) start++;
  while (end > start && isBlank(text.charCodeAt(end - 1))) end--;
  return start < end ? [start, end] : null;
}

/** 纯文字里的一段在文档里的范围。 */
export function rangeOf({ at }: FlatText, [start, end]: Span): DocRange {
  return { from: at[start]!, to: at[end - 1]! + 1 };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** 纯文字里的一段，连同前后文（不从一个字的中间切开）。 */
export function passageIn(text: string, [start, end]: Span): Passage {
  let head = Math.max(0, start - CONTEXT);
  if (head < start && isLowSurrogate(text.charCodeAt(head))) head++;
  let tail = Math.min(text.length, end + CONTEXT);
  if (tail > end && isHighSurrogate(text.charCodeAt(tail - 1))) tail--;
  return { quote: text.slice(start, end), before: text.slice(head, start), after: text.slice(end, tail) };
}

/**
 * from 到 to 选中的那段话，以及它前后紧挨着的几个字。两头的空白（空行、别的引用也算）不要；
 * 里面没有字（状态栏上“选中 0 字”）就是 null——那不算选中了一段话。
 */
export function passageAt(doc: PMNode, from: number, to: number): Passage | null {
  const flat = flatten(doc);
  const span = spanOf(flat, from, to, isSpace);
  if (!span) return null;
  const [start] = span;
  let end = Math.min(span[1], start + MAX_QUOTE);
  if (isHighSurrogate(flat.text.charCodeAt(end - 1)) && end - start > 1) end--; // 不从一个字的中间截断
  return passageIn(flat.text, [start, end]);
}

/** text 第 i 个字符起正好是 p 那段话：往前、往后各数一数，和当初记下的前后文连着有几个字符一样。 */
function agreement(text: string, i: number, { quote, before, after }: Passage): { before: number; after: number } {
  let b = 0;
  while (b < before.length && text[i - b - 1] === before[before.length - b - 1]) b++;
  let a = 0;
  while (a < after.length && text[i + quote.length + a] === after[a]) a++;
  return { before: b, after: a };
}

/**
 * 在正文里找出被引的那段话。原文里有好几处一样的话时，取前后文和当初最像的那一处；找不到（原文改过了）就是 null。
 */
export function locate(doc: PMNode, cite: { quote: string | null; before: string; after: string }): DocRange | null {
  const { quote, before, after } = cite;
  if (!quote) return null;
  const flat = flatten(doc);
  let best = -1;
  let bestScore = -1;
  for (let i = flat.text.indexOf(quote); i !== -1; i = flat.text.indexOf(quote, i + 1)) {
    const agreed = agreement(flat.text, i, { quote, before, after });
    const score = agreed.before + agreed.after;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  return best === -1 ? null : rangeOf(flat, [best, best + quote.length]);
}

/** 第 at 个字符起正好是 p 那段话，前后文也一模一样。 */
export function isAt(text: string, { quote, before, after }: Passage, at: number): boolean {
  return at >= before.length && text.startsWith(before + quote + after, at - before.length);
}

/**
 * 正文改过之后，把当初那段话重新找出来，返回它从第几个字符开始；认不准就是 null。
 *
 * 光是文字一样还不够：“海边”这样的词，别处多半也有，不能认错。下面三样得有一样：
 *   - 前后文两头都和当初记下的一样（不满 CONTEXT 个字符的那一头，得同样是正文的开头或末尾）；
 *   - 有一头是这样，另一头改过，但两头加起来还对得上 CONTEXT 的一半；
 *   - 那段话本身就有 SURE_WORDS 个字那么长。
 * known 说从第 at 个字符起的这一处是（true）、不是（false）它，或者说不准（null）：说不准的才看上面几条。
 * 有好几处时，取前后文最像的；一样像的，取离 near 最近的。
 */
export function findAgain(text: string, p: Passage, near: number, known: (at: number) => boolean | null): number | null {
  const { quote, before, after } = p;
  let best: { at: number; score: number } | null = null;
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) {
    const sure = known(i);
    if (sure === false) continue;
    const agreed = agreement(text, i, p);
    const score = agreed.before + agreed.after;
    const start = agreed.before === before.length && (before.length >= CONTEXT - 1 || i === before.length);
    const end = agreed.after === after.length && (after.length >= CONTEXT - 1 || i + quote.length + after.length === text.length);
    const around = (start && end) || ((start || end) && score >= CONTEXT / 2);
    if (!sure && !around && (quote.length < SURE_WORDS || countText(quote).words < SURE_WORDS)) continue;
    if (!best || score > best.score || (score === best.score && Math.abs(i - near) < Math.abs(best.at - near))) best = { at: i, score };
  }
  return best && best.at;
}
