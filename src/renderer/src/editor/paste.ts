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
import { Fragment, Mark, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { isInTable } from '@tiptap/pm/tables';
import { ReplaceStep } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import { DEFAULT_ALIGN, docToLines, isAlign, type Align } from '../../../shared/text';
import type { DocJson } from '../../../shared/types';
import { fitPasted, reopen, standsAlone } from './figure';
import { onlyFiles } from './image';
import { linkOf } from './link';

/** 粘贴成哪一种：纯文本，或者带着原来的格式。 */
export type PasteStyle = 'plain' | 'rich';

export interface PasteHost {
  /** 粘贴了。tr：纯文本的那一步，这就要做；rich：带着原来的格式会是什么样，剪贴板上没有格式的是 null。 */
  paste(tr: Transaction, rich: EditorState | null): void;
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
  let lines = text.split(/\r\n?|[\n\v\f]/);
  if (rich && lines.length > 1) {
    /** 每一行字后面空着几行。 */
    const blanks = new Map<string, number>();
    let last = '';
    for (const line of docToLines({ type: 'doc', content: rich.toJSON() as DocJson[] }).flatMap((l) => l.split('\n'))) {
      if (words(line)) blanks.set((last = words(line)), 0);
      else blanks.set(last, (blanks.get(last) ?? 0) + 1);
    }
    lines = lines.filter(words).flatMap((line) => [line, ...Array<string>(blanks.get(words(line)) ?? 0).fill('')]);
  }
  while (lines.length > 1 && !words(lines.at(-1)!)) lines.pop(); // 整段复制的，末尾带着换行：不是要另起一段
  return lines;
}

/** 去掉内容自己的格式，换成粘贴处的。 */
function asTyped(state: EditorState, slice: Slice): Slice {
  const { $from } = state.selection;
  const { paragraph, table, listItem } = state.schema.nodes;
  const marks = typingMarks(state);
  const textAlign = alignAt(state.doc, $from.pos);
  const plain = (node: PMNode): PMNode | PMNode[] => {
    if (node.isInline) return node.mark(linkOf(node.marks)?.addToSet(marks) ?? marks);
    if (standsAlone(node) || (node.type === table && !isInTable(state))) return node;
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
  const cells = isInTable(state) && !!rich.content.firstChild?.type.spec.tableRole;
  if (!text || cells || isOurs(html)) return asTyped(state, rich);
  const { schema, selection } = state;
  const lines = linesOf(text, html ? rich.content : null).map((line) => schema.nodes.paragraph!.create(null, line ? schema.text(line) : null));
  return asTyped(state, fitPasted(Slice.maxOpen(Fragment.from(lines)), selection.$from));
}

// ---------------------------------------------------------------------------
// 放进去
// ---------------------------------------------------------------------------

const pasteKey = new PluginKey('jpPaste');

/**
 * 在选区处粘贴 slice 的那一步，做法和编辑器自己的一样：先看有没有哪个插件接手（表格的格子、几条消息、物体……），没有就直接放。
 * 只是算出来，不执行：交给插件的不是真的 view，只有它们用得到的 state 和 dispatch。
 * 剪贴板也是空的，要放的只有 slice：不然 TipTap 会自己去看，把“1. ……”“2. ……”这样的几行换成编号列表，不管光标在哪儿。
 */
function put(state: EditorState, slice: Slice): Transaction {
  let { tr } = state;
  const view = { state, dispatch: (made: Transaction) => void (tr = made) } as unknown as EditorView;
  const others = state.plugins.filter((plugin) => plugin !== pasteKey.get(state));
  if (!others.some((plugin) => plugin.props.handlePaste?.call(plugin, view, {} as ClipboardEvent, slice))) {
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
      return [
        new Plugin({
          key: pasteKey,
          props: {
            handleDOMEvents: {
              // 输入法正在组字：这时由编辑器去改正文，字就断了，所以它留给浏览器自己粘贴。照旧让浏览器放，只是交给它的也是纯文字。
              // 头一行不套段落，套了也会断；几行粘在一句话中间，浏览器要把这一段拆开，怎么都会断
              paste(view, event) {
                const { html, text } = copied(event);
                if (!view.composing || !text || isOurs(html)) return false;
                const box = document.createElement('div');
                const [first = '', ...rest] = linesOf(text, html ? Fragment.empty : null);
                box.textContent = first;
                for (const line of rest) box.appendChild(document.createElement('p')).textContent = line;
                document.execCommand('insertHTML', false, box.innerHTML);
                event.preventDefault();
                return true;
              },
            },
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
