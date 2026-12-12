/**
 * 从文档 JSON 中提取纯文本，以及字数统计。
 * 主进程（检索、摘要）与渲染进程（状态栏、文内查找）共用同一套规则，保证两边看到的文本一致。
 */

import type { DocJson } from './types';

/**
 * 行内叶子节点在纯文本里的占位符，保证“文本偏移”与“文档位置”一一对应。
 * 引用（citation）就是这样一个节点：它显示的字（被引文章的标题、日期）不是这篇文章自己的文字，
 * 所以不计入字数、检索不到，在摘要里只留下一个空当。
 */
export const LEAF_PLACEHOLDER = String.fromCharCode(0xfffc);

const INLINE_TYPES = new Set(['text', 'hardBreak', 'citation']);

function isInline(node: DocJson): boolean {
  return INLINE_TYPES.has(node.type);
}

/** 已知的块级容器。其余没有块级子节点的节点一律当作文本块（一行）。 */
const CONTAINER_TYPES = new Set(['doc', 'bulletList', 'orderedList', 'listItem', 'blockquote']);

function inlineText(node: DocJson): string {
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : '';
  if (node.type === 'hardBreak') return '\n';
  return LEAF_PLACEHOLDER;
}

function collectLines(node: DocJson, out: string[]): void {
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

export function isDocEmpty(doc: DocJson | null | undefined): boolean {
  return docToLines(doc).every((line) => line.trim() === '');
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

export interface TextStats {
  /** 字数：每个中日韩文字或全角标点算 1，每段连续的西文（单词、数字）算 1。 */
  words: number;
  /** 字符数（不计空白）。 */
  chars: number;
  /** 其中的中日韩字符数。 */
  cjk: number;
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

function isCjk(cp: number): boolean {
  if (cp < 0x2e80) return false;
  return (
    (cp >= 0x2e80 && cp <= 0x2fdf) || // 部首
    (cp >= 0x3001 && cp <= 0x303f) || // CJK 标点
    (cp >= 0x3040 && cp <= 0x30ff) || // 假名
    (cp >= 0x3100 && cp <= 0x33ff) || // 注音、兼容字母、带圈字符等
    (cp >= 0x3400 && cp <= 0x4dbf) || // 扩展 A
    (cp >= 0x4e00 && cp <= 0x9fff) || // 基本汉字
    (cp >= 0xac00 && cp <= 0xd7af) || // 谚文音节
    (cp >= 0xf900 && cp <= 0xfaff) || // 兼容汉字
    (cp >= 0xfe30 && cp <= 0xfe4f) || // 兼容标点
    (cp >= 0xff01 && cp <= 0xff60) || // 全角 ASCII 与标点
    (cp >= 0xffe0 && cp <= 0xffe6) || // 全角符号
    (cp >= 0x20000 && cp <= 0x3ffff) // 扩展 B 及以后
  );
}

export function countText(text: string): TextStats {
  let words = 0;
  let chars = 0;
  let cjk = 0;
  let inRun = false;
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = (cp - 0xd800) * 0x400 + (lo - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (isSpace(cp)) {
      inRun = false;
      continue;
    }
    chars++;
    if (isCjk(cp)) {
      words++;
      cjk++;
      inRun = false;
    } else if (!inRun) {
      words++;
      inRun = true;
    }
  }
  return { words, chars, cjk };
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
