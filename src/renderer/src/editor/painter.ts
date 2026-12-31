/**
 * 格式刷：把一处的格式取下来，刷到另一处。
 *
 * 取下来的有两样：
 *   - 字符格式：文字上的全部标记（加粗、斜体、下划线、删除线、字体、字号、字的颜色、底色）。刷过的文字会变得和它一模一样——
 *     原来有、它没有的格式会被去掉，不是叠加上去。以后新加的标记自动算在内。只有链接不算：它是内容，刷过了还在。
 *   - 段落格式：段落的对齐方式。只在“涉及整段”时才取、才刷（见 wholeParagraphs），和 Word 的规矩一样：
 *     只选了一段话里的几个字，要的是这几个字的样子，不该连对齐方式一起带走；
 *     光标停在段落里（没有选区）、选中了整段、或者选中的字跨了段，才连段落格式一起。
 *     选区的一头伸进了某一段、却一个字都没选中它的，那一段不算（见 selectedBlocks）。
 *
 * 列表（项目符号、编号）不是格式，是文档的结构：格式刷不带它。
 *
 * 刷的范围就是选区。没有选区（只是点了一下）时刷光标挨着的那个词，同样和 Word 一样——
 * 这个词就是在那儿双击会选中的词，所以拿着刷子双击一个词，刷到的正是选中的那个。
 * 光标不挨着任何词（空行、空白处）时，改的是“接下来在这里输入的文字”用什么格式。
 *
 * 刷子一直拿着时，连着点几下算一笔，刷的是最后选中的：双击是一个词，三击是一整段（见 EditorController.painterPress）。
 * 刷一次就放下的，第一下就用掉了。
 */

import { Mark, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { isAlign, type Align } from '../../../shared/text';
import { formatOf, MAC, reformat } from './link';

/** 取下来的一份格式。 */
export interface PaintFormat {
  /** 字符格式：刷过的文字，标记就是这一组。 */
  marks: readonly Mark[];
  /** 段落的对齐方式；null 表示这次没有取段落格式（只选了一段话的一部分）。 */
  align: Align | null;
}

/** 选中的一段。题注、一条消息也算一段。 */
interface SelectedBlock {
  node: PMNode;
  pos: number;
  /** 整段都选中了。 */
  whole: boolean;
  /** 其中选中了哪些文字、引用、换行。 */
  inline: PMNode[];
}

/**
 * 选中了哪几段，按先后排。没有选区，就是光标所在的那一段。
 *
 * 一个字都没选中的那一段不算，哪怕选区的一头在它里面：按 ⇧↓ 选一行、拖到下一行的开头，选区就到了下一段的开头；
 * 从上一行的末尾拖起也一样。屏幕上看着选中的，只有中间那一段。空行没有字可选，选区越过了它就算。
 */
function selectedBlocks({ $from, empty, ranges }: Selection): SelectedBlock[] {
  const blocks: SelectedBlock[] = [];
  for (const range of ranges) {
    const { pos: from } = range.$from;
    const { pos: to } = range.$to;
    $from.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      const { size } = node.content;
      const start = Math.max(from - pos - 1, 0);
      const end = Math.min(to - pos - 1, size);
      const inline: PMNode[] = [];
      node.nodesBetween(start, end, (child) => void inline.push(child));
      if (empty || inline.length || (size === 0 && to > pos + 1)) blocks.push({ node, pos, whole: end - start === size, inline });
      return false;
    });
  }
  return blocks.sort((a, b) => a.pos - b.pos); // 选中了表格里的几格时，ranges 里排在头一个的是拖到的那一格
}

/** 是不是“涉及整段”：没有选区（光标停在某一段里）、选中了一整段、或者选中了不止一段。只有选中的都在一段话里、又没选全时才不是。 */
function wholeParagraphs({ empty }: Selection, blocks: readonly SelectedBlock[]): boolean {
  return empty || blocks.length > 1 || blocks.every((block) => block.whole);
}

/**
 * 取下当前选区的格式。
 * 没有选区：光标处“接下来输入的文字”会用的格式（工具栏上显示的就是它）。
 * 有选区：选区里各处格式不一样时，以第一个字为准（和 Word 一样），对齐也看它所在的那一段。
 */
export function pickFormat({ selection, storedMarks }: EditorState): PaintFormat {
  const { empty, $from } = selection;
  const blocks = selectedBlocks(selection);
  const inline = blocks.flatMap((block, index) => block.inline.map((node) => ({ node, index })));
  const first = inline.find(({ node }) => node.isText) ?? inline[0]; // 选中的没有字，只有一处引用的，就看它
  const marks = empty ? (storedMarks ?? $from.marks()) : (first?.node.marks ?? Mark.none);
  const align = blocks.slice(first?.index ?? 0).map(({ node }): unknown => node.attrs.textAlign).find(isAlign);
  return { marks: formatOf(marks), align: align && wholeParagraphs(selection, blocks) ? align : null };
}

/**
 * 光标挨着的那个词：光标在它里面，或者紧贴着它的头尾。没有就是 null。
 *
 * 分词的办法和编辑器处理双击时用的一样（Intl.Segmenter，中文按词典分词；两个词在光标处相接时取前面那个），
 * 所以这里得到的，就是在同一个位置双击会选中的那个词。
 */
function wordAround($pos: ResolvedPos): { from: number; to: number } | null {
  const block = $pos.parent;
  if (!block.isTextblock) return null;
  // 把这一段拼成一个字符串：文字原样，别的行内节点（硬换行）占一个不属于任何词的字符——这样第几个字符就是段内的第几个位置。
  let text = '';
  block.forEach((child) => {
    text += child.isText ? (child.text ?? '') : '\n'.repeat(child.nodeSize);
  });
  const at = $pos.parentOffset;
  const start = $pos.start();
  for (const segment of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
    if (!segment.isWordLike) continue;
    const end = segment.index + segment.segment.length;
    if (end < at) continue;
    if (segment.index > at) break;
    return { from: start + segment.index, to: start + end };
  }
  return null;
}

/** 让 from 到 to 之间的文字的格式正好是 marks。本来就是这个格式的那些部分不去动（不留下多余的步骤）。 */
function setMarks(tr: Transaction, from: number, to: number, marks: readonly Mark[]): void {
  const spans: { from: number; to: number }[] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isInline) return true;
    if (!Mark.sameSet(node.marks, reformat(node.marks, marks))) {
      const span = { from: Math.max(pos, from), to: Math.min(pos + node.nodeSize, to) };
      const last = spans.at(-1);
      if (last && last.to === span.from) last.to = span.to;
      else spans.push(span);
    }
    return false;
  });
  // 改标记不会挪动位置，所以可以先找齐、再逐段改。
  const { link, ...formats } = tr.doc.type.schema.marks;
  for (const span of spans) {
    for (const type of Object.values(formats)) tr.removeMark(span.from, span.to, type);
    for (const mark of marks) tr.addMark(span.from, span.to, mark);
  }
}

/**
 * 把一份格式刷到当前选区上：返回要执行的那一步；什么都不会变（本来就是这个格式）时返回 null。
 * 选区本身不动。
 */
export function paintTransaction(state: EditorState, format: PaintFormat): Transaction | null {
  const { selection, tr } = state;
  // 选中了表格里的几个格子时，选区是一格一段：逐段刷。
  const word = selection.empty ? wordAround(selection.$from) : null;
  const ranges = selection.empty ? (word ? [word] : []) : selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos }));
  for (const range of ranges) setMarks(tr, range.from, range.to, format.marks);

  const { align } = format;
  const blocks = selectedBlocks(selection);
  if (align !== null && wholeParagraphs(selection, blocks)) {
    for (const { node, pos } of blocks) {
      if (node.type.name === 'paragraph' && node.attrs.textAlign !== align) tr.setNodeAttribute(pos, 'textAlign', align);
    }
  }

  // 没有刷到任何文字（空行、空白处）：接下来在这里输入的文字用这个格式。
  // 放在最后做：前面改段落的步骤会让“接下来用的格式”失效。
  if (!ranges.length) tr.ensureMarks(format.marks);

  return tr.docChanged || tr.storedMarksSet ? tr : null;
}

// ---------------------------------------------------------------------------
// 鼠标：拿着刷子在正文里选中一处（或者点一下），松开时刷上去
// ---------------------------------------------------------------------------

/** 格式刷和正文里的鼠标之间的那点联系（由 EditorController 提供）。 */
export interface PainterHost {
  /** 鼠标在正文里按下了；again：是连着点的第二下、第三下。返回 true 表示刷子正拿在手里：等这一下松开，就该刷了。 */
  press(again: boolean): boolean;
  /** 那一下松开了：选区已经定下来，把格式刷上去。 */
  release(): void;
}

export function painterPlugin(host: PainterHost): Plugin {
  /** 按下之后、松开之前：用来收回登记的监听。没有按着时是 null。 */
  let forget: (() => void) | null = null;

  return new Plugin({
    key: new PluginKey('jpPainter'),
    view: () => ({
      destroy: () => forget?.(),
    }),
    props: {
      handleDOMEvents: {
        mousedown(view, event) {
          forget?.(); // 上一次按下没等到松开（比如在窗口外面松的手）：不算了
          if (event.button !== 0 || (MAC && event.ctrlKey)) return false; // macOS 上按着 ⌃ 点是右键
          const win = view.dom.ownerDocument.defaultView;
          if (!win || !host.press(event.detail === 2 || event.detail === 3)) return false; // 再往下的一下，编辑器又当成单击
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!at) return false;
          // 按在选中的字上，编辑器会当成要把它们拖走。拿着刷子时总是从按下的地方重新选：先不选着它们。
          const { selection, doc, tr } = view.state;
          if (!selection.empty && !event.shiftKey) view.dispatch(tr.setSelection(Selection.near(doc.resolve(at.pos))));
          // 编辑器自己在 document 上等这一下松开，并在那时把选区最后定下来（比如点在原有选区里面：松开才收成一个光标）。
          // 这里等在 window 上：同一个事件先到 document、后到 window，轮到这里时选区已经是最终的。
          const up = (e: MouseEvent): void => {
            if (e.button !== 0) return;
            forget?.();
            host.release();
          };
          // 没收到“松开”（在窗口外面松的手），鼠标再回来时已经没按着键：编辑器这时结束这次拖选，这里也一样，选到哪儿就刷到哪儿。
          const move = (e: MouseEvent): void => {
            if (e.buttons === 0) up(e);
          };
          win.addEventListener('mouseup', up);
          win.addEventListener('mousemove', move);
          forget = () => {
            win.removeEventListener('mouseup', up);
            win.removeEventListener('mousemove', move);
            forget = null;
          };
          return false;
        },
        // 按在一个物体旁边的空白处拖，拖的是这个物体，不是在选新的范围，结束时也没有“松开”这个事件。这一下不算。
        dragstart() {
          forget?.();
          return false;
        },
      },
    },
  });
}
