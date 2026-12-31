/**
 * 从文档 JSON 中提取纯文本，以及字数统计。
 * 主进程（检索、摘要）与渲染进程（状态栏、文内查找）共用同一套规则，保证两边看到的文本一致。
 */

import type { DocJson } from './types';

/**
 * 行内叶子节点在纯文本里的占位符，保证“文本偏移”与“文档位置”一一对应。
 * 引用（citation）就是这样一个节点：它显示的字（被引文章的标题、日期）不是这篇文章自己的文字，
 * 所以不计入字数、检索不到，在摘要里只留下一个空当。图片也用它（自成一行，见 BLOCK_LEAF_TYPES）。
 */
export const LEAF_PLACEHOLDER = String.fromCharCode(0xfffc);

const INLINE_TYPES = new Set(['text', 'hardBreak', 'citation']);

function isInline(node: DocJson): boolean {
  return INLINE_TYPES.has(node.type);
}

/** 已知的块级容器。其余没有块级子节点的节点一律当作文本块（一行）。 */
const CONTAINER_TYPES = new Set(['doc', 'bulletList', 'orderedList', 'listItem', 'blockquote']);

/**
 * 块级的叶子节点（图片）：在纯文本里自成一行，这一行只有一个占位符——和编辑器里 textBetween 给出的一样。
 * 它不计字数、检索不到；题注、表格里的字是普通的文本块，照常算。
 */
const BLOCK_LEAF_TYPES = new Set(['image']);

function inlineText(node: DocJson): string {
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : '';
  if (node.type === 'hardBreak') return '\n';
  return LEAF_PLACEHOLDER;
}

function collectLines(node: DocJson, out: string[]): void {
  if (node.type === 'horizontalRule') return; // 横线不是字
  if (BLOCK_LEAF_TYPES.has(node.type)) {
    out.push(LEAF_PLACEHOLDER);
    return;
  }
  const children = Array.isArray(node.content) ? node.content : [];
  const isContainer = CONTAINER_TYPES.has(node.type) || children.some((c) => !isInline(c));
  if (!isContainer) {
    let line = '';
    for (const child of children) line += inlineText(child);
    out.push(line);
    return;
  }
  for (const child of children) {
    if (isInline(child)) out.push(inlineText(child));
    else collectLines(child, out);
  }
}

/** 文档中每个文本块对应一个字符串，顺序与文档顺序一致。 */
export function docToLines(doc: DocJson | null | undefined): string[] {
  const out: string[] = [];
  if (doc && typeof doc === 'object' && typeof doc.type === 'string') collectLines(doc, out);
  return out;
}

export function docToText(doc: DocJson | null | undefined): string {
  return docToLines(doc).join('\n');
}

/** 只是用来排文字的节点：正文里光有它们（加上空白），就等于什么都没写。 */
const TEXT_STRUCTURE = new Set(['doc', 'paragraph', 'text', 'hardBreak', 'bulletList', 'orderedList', 'listItem']);

/**
 * 正文里有没有“东西”：有字（空白、空行不算），或者有引用、图片、表格这样的对象——它们不计字数，但它们是内容。
 * 主进程认“空白草稿”（vault.ts）和界面认“这篇还是空的”（复制为引用时）用的都是它。
 */
export function hasContent(node: DocJson): boolean {
  if (!TEXT_STRUCTURE.has(node.type)) return true;
  if (node.type === 'text') return typeof node.text === 'string' && countText(node.text).chars > 0;
  return Array.isArray(node.content) && node.content.some((child) => !!child && typeof child === 'object' && hasContent(child));
}

// ---------------------------------------------------------------------------
// 段落的对齐方式
// ---------------------------------------------------------------------------

/** 段落的对齐方式。每一段都明确是这四种之一，没有“默认”这种状态。 */
export type Align = 'left' | 'center' | 'right' | 'justify';
export const ALIGNS: readonly Align[] = ['left', 'center', 'right', 'justify'];

/** 默认对齐状态：新建的文档，第一段就用它。以后要换默认，只改这里。 */
export const DEFAULT_ALIGN: Align = 'justify';

export function isAlign(value: unknown): value is Align {
  return typeof value === 'string' && (ALIGNS as readonly string[]).includes(value);
}

/** 新建文章的正文：一个空段落，用默认对齐状态。 */
export const EMPTY_DOC: DocJson = { type: 'doc', content: [{ type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN } }] };

// ---------------------------------------------------------------------------
// 字数统计
// ---------------------------------------------------------------------------

/** 一段文字的字数，以及它由哪几样组成：words = han + punct + latin + numbers + other。 */
export interface TextStats {
  /** 字数：下面五样之和。 */
  words: number;
  /** 汉字：每个算 1。 */
  han: number;
  /** 标点和符号：中文标点每个算 1；跟着单词、数字的西文标点不算，单独的一串算 1。 */
  punct: number;
  /** 单词：连在一起的一串字母算 1（英文，以及别的用字母拼写的文字）。 */
  latin: number;
  /** 数字：连在一起的一串算 1。 */
  numbers: number;
  /** 其他文字：假名、谚文、注音、全角字母和数字……每个算 1。 */
  other: number;
  /** 字符数（不计空白）。 */
  chars: number;
  /** 空白有几个：空格、全角空格、制表符……（换行和看不见的字符不算）。 */
  spaces: number;
}

/** 比字数再多两样：段落和句子。 */
export interface TextDetail extends TextStats {
  /** 有字的段落有几个（空段落不算；段内换行不另起一段）。 */
  paragraphs: number;
  /** 句子有几个。是按标点估计的，只有标点、没有字的不算。 */
  sentences: number;
}

/** 空白：不算字数的字符（包括各种看不见的字符，以及行内对象的占位符）。 */
export function isSpace(cp: number): boolean {
  return (
    cp <= 0x20 ||
    cp === 0x7f ||
    cp === 0xa0 ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200d) ||
    cp === 0x2028 ||
    cp === 0x2029 ||
    cp === 0x202f ||
    cp === 0x205f ||
    cp === 0x2060 ||
    cp === 0x3000 ||
    cp === 0xfeff ||
    cp === 0xfffc
  );
}

/** 占地方的空白：“字符数（计空白）”多算的就是它们。 */
function isBlank(cp: number): boolean {
  return (
    cp === 0x20 || cp === 0x09 || cp === 0x3000 || cp === 0xa0 || cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x202f || cp === 0x205f
  );
}

/**
 * 一个字符是哪一种。han、punct、other 每个单独算 1 字；
 * letter、digit、sign（西文的标点和各种符号）连成一串一起算 1 字。
 */
type CharKind = 'space' | 'han' | 'punct' | 'other' | 'letter' | 'digit' | 'sign';

function kindOf(cp: number): CharKind {
  if (cp >= 0x4e00 && cp <= 0x9fff) return 'han'; // 基本汉字，最常见
  if (isSpace(cp)) return 'space';
  if (cp < 0x80) {
    if ((cp >= 0x61 && cp <= 0x7a) || (cp >= 0x41 && cp <= 0x5a)) return 'letter';
    return cp >= 0x30 && cp <= 0x39 ? 'digit' : 'sign';
  }
  if (
    (cp >= 0x2e80 && cp <= 0x2fdf) || // 部首
    cp === 0x3005 || // 々
    cp === 0x3007 || // 〇
    (cp >= 0x3400 && cp <= 0x4dbf) || // 扩展 A
    (cp >= 0xf900 && cp <= 0xfaff) || // 兼容汉字
    (cp >= 0x20000 && cp <= 0x3ffff) // 扩展 B 及以后
  ) {
    return 'han';
  }
  if (
    (cp >= 0x3040 && cp <= 0x30ff) || // 假名
    (cp >= 0x3100 && cp <= 0x33ff) || // 注音、兼容字母、带圈字符等
    (cp >= 0xac00 && cp <= 0xd7af) || // 谚文音节
    (cp >= 0xff10 && cp <= 0xff19) || // 全角数字
    (cp >= 0xff21 && cp <= 0xff3a) || // 全角大写字母
    (cp >= 0xff41 && cp <= 0xff5a) // 全角小写字母
  ) {
    return 'other';
  }
  if (
    (cp >= 0x3001 && cp <= 0x303f) || // CJK 标点
    (cp >= 0xfe30 && cp <= 0xfe4f) || // 兼容标点
    (cp >= 0xff01 && cp <= 0xff60) || // 全角标点
    (cp >= 0xffe0 && cp <= 0xffe6) // 全角符号
  ) {
    return 'punct';
  }
  const ch = String.fromCodePoint(cp);
  return /\p{L}/u.test(ch) ? 'letter' : /\p{N}/u.test(ch) ? 'digit' : 'sign';
}

/** 中文和西文共用的标点：“ ” ‘ ’ — … ·。在中文里它们和别的中文标点一样，每个算 1 字。 */
const SHARED_PUNCT = new Set([0x201c, 0x201d, 0x2018, 0x2019, 0x2014, 0x2026, 0xb7]);

/** 外文行：没有汉字，但有字母。这样的行里，上面那几个标点跟着单词走，不单独算。 */
function isForeign(line: string): boolean {
  return !/\p{Script=Han}/u.test(line) && /\p{L}/u.test(line);
}

const inWord = (kind: CharKind | null): boolean => kind === 'letter' || kind === 'digit';

export function countText(text: string): TextStats {
  const n = { han: 0, punct: 0, latin: 0, numbers: 0, other: 0 };
  let chars = 0;
  let spaces = 0;
  for (const line of text.split('\n')) {
    const foreign = isForeign(line);
    /** 正在数的这一串算哪一样：有字母就是单词；没有字母、有数字的是数字；都没有就是符号。null：不在一串里。 */
    let run: 'latin' | 'numbers' | 'punct' | null = null;
    const endRun = (): void => {
      if (run) n[run]++;
      run = null;
    };
    let prev: CharKind | null = null;
    for (let i = 0; i < line.length; ) {
      const cp = line.codePointAt(i)!;
      i += cp > 0xffff ? 2 : 1;
      const kind = kindOf(cp);
      if (kind === 'space') {
        endRun();
        if (isBlank(cp)) spaces++;
      } else {
        chars++;
        if (kind === 'han' || kind === 'punct' || kind === 'other') {
          endRun();
          n[kind]++;
        } else if (
          SHARED_PUNCT.has(cp) &&
          !foreign &&
          // 夹在单词中间的（don’t）还是单词的一部分
          !(inWord(prev) && i < line.length && inWord(kindOf(line.codePointAt(i)!)))
        ) {
          endRun();
          n.punct++;
        } else if (kind === 'letter') run = 'latin';
        else if (kind === 'digit' && run !== 'latin') run = 'numbers';
        else run ??= 'punct';
      }
      prev = kind;
    }
    endRun();
  }
  return { words: n.han + n.punct + n.latin + n.numbers + n.other, ...n, chars, spaces };
}

/** 一篇正文（每个文本块一个字符串，见 docToLines）的细分统计。 */
export function describeText(blocks: readonly string[]): TextDetail {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  let paragraphs = 0;
  let sentences = 0;
  for (const block of blocks) {
    if (countText(block).chars === 0) continue;
    paragraphs++;
    for (const { segment } of segmenter.segment(block)) {
      const s = countText(segment);
      if (s.words > s.punct) sentences++;
    }
  }
  return { ...countText(blocks.join('\n')), paragraphs, sentences };
}

/** 列表里显示的正文摘要：压缩空白，截取开头若干字符。 */
export function makeExcerpt(text: string, maxLen = 140): string {
  let out = '';
  let pendingSpace = false;
  let count = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (isSpace(cp)) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) {
      out += ' ';
      count++;
      pendingSpace = false;
    }
    out += ch;
    count++;
    if (count >= maxLen) break;
  }
  return out;
}
