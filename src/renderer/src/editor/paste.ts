/**
 * 粘贴：默认只要文字，和自己在那里打出来的一样；粘贴完，还可以改成带着原来的格式。
 *
 * 纯文本（默认）：
 *   - 字体、字号、加粗这些，接着打字会是什么样，粘贴的字就是什么样；选中了文字再粘贴，跟被换掉的那些字一样。
 *   - 一行是一段，对齐跟着粘贴处那一段；在列表里，一行是一项，空行不算；在题注、一条消息里，一行就是一行。
 *   - 图片、表格、聊天记录、横线、引用、链接不是格式，是内容：在这个软件里复制的，照样带过来，物体里面的字也不动。
 *   - “1. ……”“2. ……”这样的几行还是文字，不会变成编号列表。
 * 带格式：字体、加粗、对齐、列表、表格都照原来的（见 extensions.ts 的 alignPlugin、figure.ts 的 fitPasted）。
 *
 * 剪贴板上有格式，两种粘贴出来又不一样的，光标旁边出来“纯文本 / 带格式”（components/PasteOptions.tsx），点一下就在原处换。
 * 两种在粘贴的那一刻就都算好了，换的时候不用再读剪贴板：它也许已经是别的东西。还能不能换、现在是哪一种，在 EditorController。
 *
 * 只管粘贴。拖放是把东西挪个地方，照旧带着格式。
 */

import { Extension } from '@tiptap/core';
import { DOMParser, Fragment, Mark, Slice, type Node as PMNode, type ParseOptions, type Schema, type TagParseRule } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { tableEditingKey } from '@tiptap/pm/tables';
import { ReplaceStep } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { DEFAULT_ALIGN, docToLines, isAlign, LEAF_PLACEHOLDER, type Align } from '../../../shared/text';
import type { DocJson } from '../../../shared/types';
import { fitPasted, inOneTable, reopen, standsAlone, textOnly } from './figure';
import { onlyFiles } from './image';
import { linkOf } from './link';

/** 粘贴成哪一种：纯文本，或者带着原来的格式。 */
export type PasteStyle = 'plain' | 'rich';

export interface PasteHost {
  /** 粘贴了。tr：纯文本的那一步，这就要做；rich：带着原来的格式会是什么样，剪贴板上没有格式的是 null。 */
  paste(tr: Transaction, rich: EditorState | null): void;
}

// ---------------------------------------------------------------------------
// 读网页上的内容
// ---------------------------------------------------------------------------

/** 自己占一块地方、前后都另起一行的标签。别的（<span>、<b>……）套在字外面，和字在一行里。 */
const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BODY|D[DLT]|DIV|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6R]|HEADER|LI|MAIN|NAV|[OU]L|P|PRE|SECTION|TABLE|T[DHR]|TBODY|TFOOT|THEAD)$/;

/**
 * 网页上的一个 <br> 算什么，照它看起来的样子：自己占着一行的，是一个空行；一段末尾的看不见，不算；别的是一段里换了行。
 * 编辑器自己的认法对不上：<div> 里只有一个 <br> 的（Gmail 这样写空行）整个不要，两段之间单独的一个（谷歌文档）、
 * 套着 <span> 的（公众号）又当成换行，一个空行成了两行。
 */
function lineBreak(br: Node): Omit<TagParseRule, 'tag'> | null {
  if (br.nodeName !== 'BR') return null;
  /** 同一行里挨着 node 的那个字、那个 <br>，空白不算；它就在这一行的头（尾）上的是 null。 */
  const beside = (node: Node, sibling: 'previousSibling' | 'nextSibling', end: 'lastChild' | 'firstChild'): Node | null => {
    do {
      while (!node[sibling]) if (BLOCK.test((node = node.parentNode!).nodeName)) return null;
      node = node[sibling]!;
      while (!BLOCK.test(node.nodeName) && node[end]) node = node[end]!;
      if (BLOCK.test(node.nodeName)) return null;
    } while (node.nodeName !== 'BR' && !(node.nodeName === '#text' && /[^ \t\r\n\f]/.test(node.nodeValue!)));
    return node;
  };
  let before: Node | null = br;
  do before = beside(before, 'previousSibling', 'lastChild');
  while (before?.nodeName === 'BR'); // 连着的几个，各是一个空行
  let block = br.parentNode!;
  while (!BLOCK.test(block.nodeName)) block = block.parentNode!;
  if (!before && block.nodeName !== 'P') return { node: 'paragraph' };
  return beside(br, 'nextSibling', 'firstChild') ? null : { ignore: true };
}

/**
 * 内容自带的样式表，写进各个标签自己的 style 里。苹果的软件、Excel 把格式都放在那里面，而它在这里不会生效：CSP 不让（见 index.html）。
 * 标签自己写着的优先，然后是排在后面的规则，所以从后往前，一条条垫在前面。链接的样子不要：粘贴进来只有字（见 link.ts）。
 */
function applyStyleSheets(dom: Element): void {
  for (const { textContent } of dom.querySelectorAll('style')) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(textContent!);
    for (const rule of [...sheet.cssRules].reverse()) {
      if (!(rule instanceof CSSStyleRule)) continue;
      for (const el of dom.querySelectorAll<HTMLElement>(rule.selectorText)) if (!el.closest('a')) el.style.cssText = rule.style.cssText + el.style.cssText;
    }
  }
}

/**
 * 网页上的表格，先理成这里放得下的样子。这里的格子只放得下一段段文字；碰到放不下的，编辑器把外面的表格从那里拆开，
 * 后面的字、后面的格子没了着落，有的就丢了。邮件的版面是表格一层套一层排出来的，正是这样。
 *   - 表格的标题（<caption>）成为它前面的一段；只有一格、里面又是表格的，是排版用的，只要里面的内容；
 *   - 别的格子里的表格，一行是一段，格子之间空一格；列表一项是一段；横线不要。
 */
function fitTables(dom: Element): void {
  const block = (nodes: Iterable<Node | string>): Element => {
    const div = dom.ownerDocument.createElement('div'); // 不是页面自己的 document：内容不该在页面里活过来
    div.append(...nodes);
    return div;
  };
  for (const caption of dom.querySelectorAll('caption')) (caption.parentElement === dom ? caption : caption.parentElement!).before(block(caption.childNodes));
  for (const table of dom.querySelectorAll('table')) {
    const cells = [...table.rows].flatMap((row) => [...row.cells]);
    if (cells.length === 1 && cells[0]!.querySelector('table')) table.replaceWith(block(cells[0]!.childNodes));
  }
  for (const el of dom.querySelectorAll(':is(td, th) :is(table, ul, ol, li, hr)')) {
    const rows = el instanceof HTMLTableElement ? [...el.rows].map((row) => [...row.cells].flatMap((cell, i) => [...(i ? ['\t'] : []), ...cell.childNodes])) : [[...el.childNodes]];
    el.replaceWith(...rows.map(block));
  }
}

class ClipboardParser extends DOMParser {
  override parseSlice(dom: Node, options: ParseOptions = {}): Slice {
    const ours = options.preserveWhitespace; // 这个软件里复制的（见 isOurs）：每一个 <br> 都是换行
    if (!ours) applyStyleSheets(dom as Element);
    fitTables(dom as Element); // 不分是不是：用同一种编辑器的网页，格子里也会有列表、表格
    return super.parseSlice(dom, { ...options, ruleFromNode: ours ? undefined : lineBreak } as ParseOptions);
  }
}

// ---------------------------------------------------------------------------
// 粘贴处的格式
// ---------------------------------------------------------------------------

/** 在选区处打字，字是什么格式；选中了文字的，和被换掉的那些字一样。 */
function typingMarks({ selection, storedMarks }: EditorState): readonly Mark[] {
  const { empty, $from, $to } = selection;
  return storedMarks ?? (empty ? $from.marks() : ($from.marksAcross($to) ?? Mark.none));
}

/**
 * pos 所在的那一段的对齐方式。pos 落在两段之间时，是紧挨在它前面的那一段；前面没有（选中了几个格子、全选了），就看后面。
 * 都没有是默认对齐。
 */
export function alignAt(doc: PMNode, pos: number): Align {
  const $pos = doc.resolve(pos);
  let node: PMNode | null = $pos.parent;
  if (node.type.name !== 'paragraph') {
    node = $pos.nodeBefore;
    while (node && node.type.name !== 'paragraph') node = node.lastChild;
    node ??= $pos.nodeAfter;
  }
  const value: unknown = node?.attrs.textAlign;
  return isAlign(value) ? value : DEFAULT_ALIGN;
}

// ---------------------------------------------------------------------------
// 纯文本的那一种
// ---------------------------------------------------------------------------

/** 剪贴板上的两份：带格式的，和纯文字的。没有的那份是空的。 */
const copied = ({ clipboardData }: ClipboardEvent): { html: string; text: string } => ({
  html: clipboardData?.getData('text/html') ?? '',
  text: clipboardData?.getData('text/plain') ?? '',
});

/** 是这个软件里复制的（用同一种编辑器的网页也会这样写，照着做也对）。 */
const isOurs = (html: string): boolean => html.includes('data-pm-slice');

/**
 * 剪贴板上的纯文字，一行行分开。rich：带格式的那一份；剪贴板上只有纯文字的是 null。
 * 带格式的那一份也在时，哪里有空行以它为准：浏览器在纯文字里给每两段之间都写上一个空行，网页上真空着的一行又写成三个。
 */
function linesOf(text: string, rich: Fragment | null): string[] {
  const words = (line: string): string => line.replace(/\s+/g, '');
  // 占位符是备忘录这样的软件写在图片那里的，图片过不来。最后两种换行，是苹果的软件里按 ⇧⏎ 换的
  let lines = text.replaceAll(LEAF_PLACEHOLDER, '').split(/\r\n?|[\n\v\f\p{Zl}\p{Zp}]/u);
  if (rich && lines.length > 1) {
    const type = rich.firstChild?.isInline ? 'paragraph' : 'doc'; // 从一段里复制的几行，外面没有套段落
    const shown = docToLines({ type, content: rich.toJSON() as DocJson[] }).flatMap((l) => l.split('\n')).map(words);
    const known = new Set(shown);
    let at = 0; // 对到带格式的那一份的第几行了：同样的一行可能有好几处，各处后面空着几行不一样
    lines = lines.filter(words).flatMap((line) => {
      const found = known.has(words(line)) ? shown.indexOf(words(line), at) : -1;
      if (found < 0) return line;
      for (at = found + 1; at < shown.length && !shown[at]; ) at++;
      return [line, ...Array<string>(at - found - 1).fill('')];
    });
  }
  while (lines.length > 1 && !words(lines.at(-1)!)) lines.pop(); // 整段复制的，末尾带着换行：不是要另起一段
  return lines;
}

/** 一行一段。 */
function paragraphs(schema: Schema, lines: string[], marks?: readonly Mark[]): Slice {
  return Slice.maxOpen(Fragment.from(lines.map((line) => schema.nodes.paragraph!.create(null, line ? schema.text(line, marks) : null))));
}

/** 去掉内容自己的格式，换成粘贴处的。 */
function asTyped(state: EditorState, slice: Slice): Slice {
  const { $from } = state.selection;
  const { paragraph, table, listItem } = state.schema.nodes;
  const marks = typingMarks(state);
  const textAlign = alignAt(state.doc, $from.pos);
  const plain = (node: PMNode): PMNode | PMNode[] => {
    if (node.isInline) return node.mark(linkOf(node.marks)?.addToSet(marks) ?? marks);
    if (standsAlone(node) || (node.type === table && !inOneTable(state))) return node;
    const inside = node.children.flatMap(plain);
    if (node.type === paragraph) return paragraph.create({ textAlign }, inside);
    return node.isTextblock || node.type.spec.tableRole ? node.type.create(node.attrs, inside) : inside; // 列表：剩下一段段文字
  };
  const nodes = slice.content.content.flatMap(plain);
  if ($from.depth > 1 && $from.node(-1).type === listItem && nodes.every((node) => node.type === paragraph)) {
    const items = nodes.filter((line) => line.content.size > 0).map((line) => listItem.create(null, line));
    return Slice.maxOpen(Fragment.from(items), false);
  }
  return reopen(slice, nodes);
}

/** 粘贴成纯文本，放进去的是什么。rich：带格式的那一份（剪贴板上只有纯文字的，就是那些文字）。 */
function plainSlice(state: EditorState, rich: Slice, html: string, text: string): Slice {
  // 这个软件里复制的，里面的东西都认得出来，只去掉格式；几个格子粘贴到表格里也一样，还是一格对一格。别处复制的，要的是它自己给的纯文字
  const cells = inOneTable(state) && !!rich.content.firstChild?.type.spec.tableRole;
  if (!text || cells || isOurs(html)) return asTyped(state, rich);
  return asTyped(state, fitPasted(paragraphs(state.schema, linesOf(text, html ? rich.content : null)), state.selection.$from));
}

// ---------------------------------------------------------------------------
// 放进去
// ---------------------------------------------------------------------------

const pasteKey = new PluginKey('jpPaste');

/**
 * 在选区处粘贴 slice 的那一步，做法和编辑器自己的一样：先看有没有哪个插件接手（表格的格子、几条消息、物体……），没有就直接放。
 * 选区只有一头在表格里的，不问表格的那一个（见 inOneTable）。
 * 只是算出来，不执行：交给插件的不是真的 view，只有它们用得到的 state 和 dispatch。
 * 剪贴板也是空的，要放的只有 slice：不然 TipTap 会自己去看，把“1. ……”“2. ……”这样的几行换成编号列表，不管光标在哪儿。
 */
function put(state: EditorState, slice: Slice): Transaction {
  let { tr } = state;
  const view = { state, dispatch: (made: Transaction) => void (tr = made) } as unknown as EditorView;
  const others = state.plugins.filter((plugin) => plugin !== pasteKey.get(state) && (inOneTable(state) || plugin !== tableEditingKey.get(state)));
  let taken = false;
  try {
    taken = others.some((plugin) => plugin.props.handlePaste?.call(plugin, view, {} as ClipboardEvent, slice));
  } catch {
    // prosemirror-tables 放不了右下角被上面的合并格占着的几格（放完去选中它们的时候出错）。由它去的话，浏览器会自己粘贴：只放里面的字，一格一段
    slice = textOnly(slice);
  }
  if (!taken) {
    const { firstChild, childCount } = slice.content;
    if (childCount === 1 && !slice.openStart && !slice.openEnd) tr.replaceSelectionWith(firstChild!, false);
    else tr.replaceSelection(slice);
  }
  // 在文末粘贴了一条横线，选中的是它，接着打的字会把它换掉：下面补一行，光标到那里
  const { size } = tr.doc.content;
  if (tr.selection.to === size) tr.insert(size, state.schema.nodes.paragraph!.create()).setSelection(TextSelection.create(tr.doc, size + 1));
  return tr.scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste');
}

/** 把正文和光标换成 to 的样子：只换掉不一样的那一截，别处的批注、撤销历史都不受影响。 */
export function turnInto({ doc, tr }: EditorState, to: EditorState): Transaction {
  const start = doc.content.findDiffStart(to.doc.content);
  if (start !== null) {
    const end = doc.content.findDiffEnd(to.doc.content)!;
    const overlap = Math.max(0, start - Math.min(end.a, end.b)); // 两头找到的重叠了（“哈哈”变成“哈哈哈”）：往后让一让
    tr.step(new ReplaceStep(start, end.a + overlap, to.doc.slice(start, end.b + overlap)));
  }
  return tr.setSelection(Selection.fromJSON(tr.doc, to.selection.toJSON())).scrollIntoView();
}

export function Paste(host: PasteHost): Extension {
  return Extension.create({
    name: 'jpPaste',
    priority: 1000, // 排在别的处理粘贴的插件前面
    addProseMirrorPlugins() {
      const { schema } = this.editor;
      return [
        new Plugin({
          key: pasteKey,
          props: {
            handleDOMEvents: {
              // 输入法正在组字：这时由编辑器去改正文，字就断了，所以它留给浏览器自己粘贴。照旧让浏览器放，只是交给它的只有纯文字，
              // 还先换成粘贴处装得下的样子（fitPasted）：题注、一句话里放不下段落，浏览器硬拆开，光标后面原有的字就没了。
              // 那里的几行之间写换行符，编辑器读成一行里换行；写成 <br> 的话，在末尾浏览器会把后面几行放到外面去，也没了。
              // 别处头一行不套段落，套了组字会断；几行粘在一段话中间，浏览器要把这一段拆开，怎么都会断
              paste(view, event) {
                if (!view.composing) return false;
                event.preventDefault(); // 不拦的话，它放的是带格式的那一份
                const { html, text } = copied(event);
                const { content } = fitPasted(paragraphs(schema, linesOf(text, html ? Fragment.empty : null)), view.state.selection.$from);
                const box = document.createElement('div');
                if (content.firstChild?.isInline) box.textContent = content.textBetween(0, content.size, '', '\n');
                else content.forEach((line, _, i) => (i ? box.appendChild(document.createElement('p')) : box).append(line.textContent));
                if (box.innerHTML) document.execCommand('insertHTML', false, box.innerHTML);
                return true;
              },
            },
            clipboardParser: new ClipboardParser(schema, DOMParser.fromSchema(schema).rules),
            clipboardTextParser: (text, $at) => paragraphs(schema, linesOf(text, null), $at.marks()), // 从别的软件里拖进来的纯文字
            handlePaste({ state }, event, slice) {
              if (onlyFiles(event, slice).length) return false; // 截图、复制的一张图片：见 image.ts
              const { html, text } = copied(event);
              const plain = plainSlice(state, slice, html, text);
              if (!plain.size) return html !== ''; // 只有这里放不了的东西（比如网页上的一张图）：什么都不动，选中的字也留着
              const rich = html ? state.applyTransaction(put(state, slice)).state : null;
              host.paste(put(state, plain).ensureMarks(typingMarks(state)), rich); // 接着打的字还是这个格式
              return true;
            },
          },
        }),
      ];
    },
  });
}
