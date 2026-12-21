/**
 * 引用：正文里指向另一篇文章——或者其中一段话——的一处链接。
 *
 * 它是文档里的一个行内节点（citation），像一个字一样跟着文字走：可以加粗、改字号，可以被选中、复制、删除、撤销。
 * 节点里只记“引的是谁”和“显示成什么样”：
 *   - target：被引文章的 id；
 *   - quote：被引的那段话（纯文字）；null 表示引的是整篇文章；
 *   - before / after：引的时候，这段话前后紧挨着的几个字——原文里有好几处一样的话时，靠它们认出是哪一处；
 *   - show / paren：显示被引文章的日期、标题还是两样都要，要不要整个放进括号里。
 *
 * 显示出来的字（标题、日期）不存在节点里，每次都现取被引文章当前的标题和固有时间：
 * 被引的文章改了标题、改了日期，引用它的地方都跟着变；它被永久删除了，引用就显示成“已不存在”。
 * （作者只有自己一个人，所以不像学术引用那样写“作者，年份”，而是写日期、标题。）
 *
 * 被引的文章本身一个字都不动：引用一段话并不在原文里留记号——不然引用一篇旧日记，就会让那篇日记多出一次“修改”。
 * 跳转时拿记下的那段话到原文里去找（locate）；原文后来改过、找不到了，就只跳到那篇文章，并如实说一声。
 *
 * 记下的那段话只留在文件里（加密的）和这个窗口的内存里：连同引用一起复制文字时，它不进剪贴板（见下面的 carry）。
 *
 * 怎么引（“复制为引用 / 粘贴引用”）在 EditorController，点了之后怎么跳、怎么回来在 actions.ts。
 */

import { Node } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type NodeView } from '@tiptap/pm/view';
import { t } from '../../../shared/i18n';
import { hasContent, isSpace, LEAF_PLACEHOLDER, makeExcerpt } from '../../../shared/text';
import { formatStampDate } from '../../../shared/time';
import { CITE_SHOWS, type CiteShow, type CiteStyle, type DocJson } from '../../../shared/types';

/** 引的是什么：哪篇文章，其中哪段话（整篇则没有）。 */
export interface CiteSource {
  target: string;
  quote: string | null;
  before: string;
  after: string;
}

/** 被引的文章现在的样子（显示一处引用要用到的那几项）。 */
export interface CiteTarget {
  title: string;
  /** 固有时间。 */
  inherent: string;
  /** 在回收站里。 */
  trashed: boolean;
}

/** 引用和界面之间的那点联系。 */
export interface CiteHost {
  /** 被引的文章现在叫什么、是哪一天的；已经不存在就是 null。 */
  lookup(id: string): CiteTarget | null;
  /**
   * 用户点了一处引用（after 是紧跟在它后面的位置）。返回 true 表示这一下用来跳转了。
   * 只用来显示内容的编辑器（历史版本的预览）不提供：那里的引用点了没有反应。
   */
  follow?(cite: CiteSource, after: number): boolean;
}

/** 一段话最多记这么长（再长也只记开头这些：够认出它在哪儿，跳过去时标出的也是这一截）。 */
export const MAX_QUOTE = 1000;
/** 前后各记这么多个字，用来在好几处一样的话里认出原来那一处。 */
const CONTEXT = 24;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

// ---------------------------------------------------------------------------
// 显示成什么
// ---------------------------------------------------------------------------

function isShow(value: unknown): value is CiteShow {
  return (CITE_SHOWS as readonly unknown[]).includes(value);
}

export function styleOf(node: PMNode): CiteStyle {
  // 不认识的写法（比如以后的版本加的）按最基本的样子显示；节点里原来的值不动。
  return { show: isShow(node.attrs.show) ? node.attrs.show : 'date', paren: node.attrs.paren !== false };
}

export function sourceOf(node: PMNode): CiteSource {
  const { target, quote, before, after } = node.attrs as Record<string, unknown>;
  return {
    target: typeof target === 'string' ? target : '',
    quote: typeof quote === 'string' && quote !== '' ? quote : null,
    before: typeof before === 'string' ? before : '',
    after: typeof after === 'string' ? after : '',
  };
}

/**
 * 一处引用在正文里显示的字，例如“（2026年12月5日）”“《周末去了海边》”。
 * 标点（括号、书名号）和日期的写法跟着界面语言；没有标题的文章，哪种样子都只写日期。
 */
export function citeLabel(style: CiteStyle, target: CiteTarget | null): string {
  const m = t().cite;
  const wrap = (inner: string): string => (style.paren ? m.paren(inner) : inner);
  if (!target) return wrap(m.missing);
  const date = formatStampDate(target.inherent, false);
  if (target.title === '' || style.show === 'date') return wrap(date);
  const title = m.titled(target.title);
  if (style.show === 'title') return wrap(title);
  return style.paren ? m.bothParen(title, date) : m.both(title, date);
}

/** 把一段话缩成一行、最多 max 个字（给提示、菜单用）。 */
export function brief(text: string, max: number): string {
  const line = [...makeExcerpt(text, max + 1)];
  return line.length > max ? `${line.slice(0, max).join('')}…` : line.join('');
}

/** 鼠标停在一处引用上时的说明：被引的是哪篇、哪段话。 */
export function citeTip(cite: CiteSource, target: CiteTarget | null): string {
  const m = t().cite;
  if (!target) return m.tipMissing;
  const lines = [m.tipEntry(target.title || t().common.untitled, formatStampDate(target.inherent, false))];
  if (target.trashed) lines.push(m.tipTrashed);
  if (cite.quote !== null) lines.push(m.tipQuote(brief(cite.quote, 120)));
  lines.push(m.tipFollow);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 一段话在正文里的位置
// ---------------------------------------------------------------------------

/**
 * 把正文拼成一个字符串，规则和 shared/text.ts 的 docToText 一样（一个文本块一行，硬换行也是换行，
 * 别的行内节点占一个占位符，图片这样的块级叶子节点自成一行、只有一个占位符）；
 * at[i] 是第 i 个字符在文档里的位置（换行符记在它后面那个文本块的开头）。
 */
export function flatten(doc: PMNode): { text: string; at: number[] } {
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

/**
 * 正文里什么都没有：没有字（空白、空行不算），也没有引用、图片、表格这样的对象。
 * 和主进程认“空白草稿”用的是同一个标准（shared/text.ts 的 hasContent）。
 */
export function isBlankDoc(doc: PMNode): boolean {
  return !hasContent(doc.toJSON() as DocJson);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * from 到 to 选中的那段话，以及它前后紧挨着的几个字。两头的空白（空行、别的引用也算）不要；
 * 里面没有字（状态栏上“选中 0 字”）就是 null——那不算选中了一段话。
 */
export function passageAt(doc: PMNode, from: number, to: number): Omit<CiteSource, 'target'> | null {
  const { text, at } = flatten(doc);
  let start = 0;
  while (start < at.length && at[start]! < from) start++;
  let end = start;
  while (end < at.length && at[end]! < to) end++;
  while (start < end && isSpace(text.charCodeAt(start))) start++;
  while (end > start && isSpace(text.charCodeAt(end - 1))) end--;
  if (end === start) return null;
  end = Math.min(end, start + MAX_QUOTE);
  if (isHighSurrogate(text.charCodeAt(end - 1)) && end - start > 1) end--; // 不从一个字的中间截断
  const quote = text.slice(start, end);
  let head = Math.max(0, start - CONTEXT);
  if (head < start && isLowSurrogate(text.charCodeAt(head))) head++;
  let tail = Math.min(text.length, end + CONTEXT);
  if (tail > end && isHighSurrogate(text.charCodeAt(tail - 1))) tail--;
  return { quote, before: text.slice(head, start), after: text.slice(end, tail) };
}

/**
 * 在正文里找出被引的那段话。原文里有好几处一样的话时，取前后文和当初最像的那一处；找不到（原文改过了）就是 null。
 */
export function locate(doc: PMNode, cite: Pick<CiteSource, 'quote' | 'before' | 'after'>): { from: number; to: number } | null {
  const { quote, before, after } = cite;
  if (!quote) return null;
  const { text, at } = flatten(doc);
  let best = -1;
  let bestScore = -1;
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) {
    let score = 0;
    // 往前、往后各数一数，和当初记下的前后文连着有几个字一样。
    for (let k = 1; k <= before.length && text[i - k] === before[before.length - k]; k++) score++;
    for (let k = 0; k < after.length && text[i + quote.length + k] === after[k]; k++) score++;
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  }
  if (best === -1) return null;
  return { from: at[best]!, to: at[best + quote.length - 1]! + 1 };
}

/**
 * 选区碰到的引用。没有选区：光标紧挨着的那一处（两边都有时取前面那处——刚粘贴进来的引用就在光标前面）；
 * 有选区：选中的每一处。
 */
export function citationsAt(state: EditorState): { pos: number; node: PMNode }[] {
  const { from, to, empty, $from } = state.selection;
  const isCite = (node: PMNode | null | undefined): node is PMNode => node?.type.name === 'citation';
  if (empty) {
    if (isCite($from.nodeBefore)) return [{ pos: from - 1, node: $from.nodeBefore }];
    if (isCite($from.nodeAfter)) return [{ pos: from, node: $from.nodeAfter }];
    return [];
  }
  const out: { pos: number; node: PMNode }[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (isCite(node) && pos >= from && pos < to) out.push({ pos, node });
    return true;
  });
  return out;
}

// ---------------------------------------------------------------------------
// 画在页面上
// ---------------------------------------------------------------------------

/** 页面上现在画着的每一处引用（正文里的，以及历史版本预览里的）。 */
const live = new Set<CiteView>();

/**
 * 把页面上的引用都重画一遍。它们显示的是“别的文章”的标题和日期，那些东西变了（改标题、改日期、删除、换界面语言），
 * 文档本身并没有变，编辑器不会自己重画——所以由界面在这些时候来叫一声。
 */
export function refreshCitations(): void {
  for (const view of live) view.render();
}

class CiteView implements NodeView {
  readonly dom: HTMLElement;

  constructor(
    private node: PMNode,
    private readonly host: CiteHost,
  ) {
    this.dom = document.createElement('span');
    this.dom.className = 'jp-cite';
    if (host.follow) this.dom.setAttribute('role', 'link');
    this.render();
    live.add(this);
  }

  /** 按被引文章现在的标题、日期把字写上去。没有变化的就不去碰页面（这里会被叫得很勤：文章列表每变一次就来一遍）。 */
  render(): void {
    const cite = sourceOf(this.node);
    const target = this.host.lookup(cite.target);
    const label = citeLabel(styleOf(this.node), target);
    const tip = this.host.follow ? citeTip(cite, target) : '';
    if (this.dom.textContent !== label) this.dom.textContent = label;
    if (this.dom.title !== tip) this.dom.title = tip;
    this.dom.classList.toggle('missing', target === null);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  destroy(): void {
    live.delete(this);
  }
}

// ---------------------------------------------------------------------------
// 点击，以及跳到原文之后标出被引的那段话
// ---------------------------------------------------------------------------

/** 插件的状态：跳到原文之后标着的那段话（没有标着时是空的）。 */
const citeKey = new PluginKey<DecorationSet>('jpCite');

/** 在这一步里把 range 这段话标出来（null：不再标着）。这一步不进撤销历史。 */
export function markPassage(tr: Transaction, range: { from: number; to: number } | null): Transaction {
  return tr.setMeta(citeKey, range).setMeta('addToHistory', false);
}

/**
 * 去掉一份编辑状态里标着的那段话（文档、光标、撤销历史都不变）。
 * 文章被切走、状态暂存起来之前调用：下次再打开它，不该还标着上一次跳转的那段话。
 */
export function stripPassage(state: EditorState): EditorState {
  return markedPassage(state) ? state.apply(markPassage(state.tr, null)) : state;
}

/** 现在标着的那段话在哪儿；没有标着就是 null。 */
export function markedPassage(state: EditorState): { from: number; to: number } | null {
  const mark = citeKey.getState(state)?.find()[0];
  return mark ? { from: mark.from, to: mark.to } : null;
}

function citePlugin(host: CiteHost): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: citeKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, shown, _oldState, newState) {
        const range = tr.getMeta(citeKey) as { from: number; to: number } | null | undefined;
        if (range) return DecorationSet.create(newState.doc, [Decoration.inline(range.from, range.to, { class: 'jp-cited' })]);
        // 一直标到正文有改动、或者离开这篇文章为止（离开时由 stripPassage 去掉）。只是挪光标、选文字不算：
        // 不然习惯双击链接的人，第二下点下去就把刚标出来的东西点没了。
        if (range === null || tr.docChanged) return DecorationSet.empty;
        return shown;
      },
    },
    props: {
      decorations: (state) => citeKey.getState(state) ?? null,
      handleClickOn(_view, _pos, node, nodePos, event, direct) {
        if (!direct || node.type.name !== 'citation' || event.button !== 0) return false;
        // 按着修饰键点，照常是选择文字的手势（比如按着 Shift 把选区延伸到这里），不跳转。
        if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
        return host.follow?.(sourceOf(node), nodePos + node.nodeSize) ?? false;
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

/**
 * 连同文字一起复制（剪切、拖动）出去的引用，被引的那段话不写进剪贴板：那是另一篇文章里的文字，用户要复制的并不是它，
 * 写进去的话它会藏在看不见的属性里，跟着粘贴到别的软件里去。剪贴板里只带一个号码，粘贴回来时凭号码在这里取回那段话；
 * 取不到（换了一个窗口、换了一个文件、软件重新打开过）就当作引的是整篇文章。
 */
const carried = new Map<string, CiteSource>();
const CARRIED_LIMIT = 500;
/** 每个窗口、每次打开都不一样的前缀：别处发出去的号码，在这里一个也对不上。 */
const CARRY_PREFIX = Math.random().toString(36).slice(2, 10);
let carrySeq = 0;

/** 记下一处要带出去的引用，返回写进剪贴板的号码。记得太多时，最早的那些作废。 */
function carry(cite: CiteSource): string {
  const ticket = `${CARRY_PREFIX}-${++carrySeq}`;
  carried.set(ticket, cite);
  for (const oldest of carried.keys()) {
    if (carried.size <= CARRIED_LIMIT) break;
    carried.delete(oldest);
  }
  return ticket;
}

/** 粘贴进来的一处引用当初带出去时记下的内容；号码对不上（或者引的不是同一篇文章）就是 null。 */
function claim(element: HTMLElement): CiteSource | null {
  const cite = carried.get(element.getAttribute('data-ticket') ?? '');
  return cite && cite.target === element.getAttribute('data-jp-cite') ? cite : null;
}

/**
 * 之前带出去的引用全部作废。文件关闭、还原、恢复之后调用：记着的是那个文件里的原文，
 * 不能在这个窗口接着打开另一个文件之后，被一次粘贴带进那个文件里去。
 */
export function dropCarried(): void {
  carried.clear();
}

export function Citation(host: CiteHost): Node {
  const labelOf = (node: PMNode): string => citeLabel(styleOf(node), host.lookup(sourceOf(node).target));

  return Node.create({
    name: 'citation',
    group: 'inline',
    inline: true,
    atom: true,
    // 不能单独“选中这个节点”：方向键一步越过它，退格一下删掉它，和一个字一样。
    selectable: false,

    addAttributes() {
      // 每一项都写明类型：从文件里读出来的引用要是哪一项类型不对，这篇文章会按“含有不认识的内容”只读打开（见 controller.ts 的 buildDoc），
      // 而不是带着怪数据继续编辑。
      // parseHTML / renderHTML 管的是复制、粘贴：引的是谁、显示成什么样写在剪贴板里，粘回来还是一处引用；
      // 被引的那段话（quote、before、after）不写进去，粘贴时凭号码取回（见 carry / claim）。
      return {
        target: {
          default: '',
          validate: 'string',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-jp-cite') ?? '',
          renderHTML: (attrs: Record<string, unknown>) => ({ 'data-jp-cite': attrs.target }),
        },
        quote: {
          default: null,
          validate: 'string|null',
          rendered: false,
          parseHTML: (element: HTMLElement) => claim(element)?.quote ?? null,
        },
        before: {
          default: '',
          validate: 'string',
          rendered: false,
          parseHTML: (element: HTMLElement) => claim(element)?.before ?? '',
        },
        after: {
          default: '',
          validate: 'string',
          rendered: false,
          parseHTML: (element: HTMLElement) => claim(element)?.after ?? '',
        },
        show: {
          default: 'date',
          validate: 'string',
          parseHTML: (element: HTMLElement) => {
            const value = element.getAttribute('data-show');
            return isShow(value) ? value : 'date';
          },
          renderHTML: (attrs: Record<string, unknown>) => ({ 'data-show': attrs.show }),
        },
        paren: {
          default: true,
          validate: 'boolean',
          parseHTML: (element: HTMLElement) => element.getAttribute('data-paren') !== 'false',
          renderHTML: (attrs: Record<string, unknown>) => ({ 'data-paren': attrs.paren === false ? 'false' : 'true' }),
        },
      };
    },

    parseHTML() {
      // 排在别的规则前面认：<span> 也是“字体、字号”那个标记用的标签。
      return [
        {
          tag: 'span[data-jp-cite]',
          priority: 60,
          getAttrs: (element: HTMLElement) => (ID.test(element.getAttribute('data-jp-cite') ?? '') ? null : false),
        },
      ];
    },

    // 复制出去的样子：一个 <span>，里面是当时显示的字（粘到别的软件里，看到的就是这些字）；
    // 引了一段话的，另带一个取回那段话用的号码。（页面上画的不是它，是上面的 CiteView。）
    renderHTML({ node, HTMLAttributes }) {
      const cite = sourceOf(node);
      const ticket = cite.quote === null ? {} : { 'data-ticket': carry(cite) };
      return ['span', { class: 'jp-cite', ...HTMLAttributes, ...ticket }, labelOf(node)];
    },

    renderText({ node }) {
      return labelOf(node);
    },

    addNodeView() {
      return ({ node }) => new CiteView(node, host);
    },

    addProseMirrorPlugins() {
      return [citePlugin(host)];
    },
  });
}
