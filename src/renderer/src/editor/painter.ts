/**
 * 格式刷：把一处的格式取下来，刷到另一处。
 *
 * 取下来的有两样：
 *   - 字符格式：文字上的全部标记（加粗、斜体、下划线、删除线、字体、字号）。刷过的文字会变得和它一模一样——
 *     原来有、它没有的格式会被去掉，不是叠加上去。以后新加的标记（比如颜色）自动算在内。
 *   - 段落格式：段落的对齐方式。只在“涉及整段”时才取、才刷（见 wholeParagraphs），和 Word 的规矩一样：
 *     只选了一段话里的几个字，要的是这几个字的样子，不该连对齐方式一起带走；
 *     光标停在段落里（没有选区）、选中了整段、或者选区跨了段，才连段落格式一起。
 *
 * 列表（项目符号、编号）不是格式，是文档的结构：格式刷不带它。
 *
 * 刷的范围就是选区。没有选区（只是点了一下）时刷光标挨着的那个词，同样和 Word 一样——
 * 这个词就是在那儿双击会选中的词，所以拿着刷子双击一个词，刷到的正是选中的那个。
 * 光标不挨着任何词（空行、空白处）时，改的是“接下来在这里输入的文字”用什么格式。
 */

import { Mark, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Selection, type Transaction } from '@tiptap/pm/state';
import { isAlign, type Align } from '../../../shared/text';

/** 取下来的一份格式。 */
export interface PaintFormat {
  /** 字符格式：刷过的文字，标记就是这一组。 */
  marks: readonly Mark[];
  /** 段落的对齐方式；null 表示这次没有取段落格式（只选了一段话的一部分）。 */
  align: Align | null;
}

/**
 * 选区是不是“涉及整段”：没有选区（光标停在某一段里）、选中了一整段、或者跨了段。
 * 只有选区完全落在一段话里面、又没把它选全时才不是。
 */
function wholeParagraphs(selection: Selection): boolean {
  const { $from, $to, empty } = selection;
  if (empty || !$from.sameParent($to) || !$from.parent.isTextblock) return true;
  return $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size;
}

/**
 * 什么都没设的 textStyle 不算格式：它看不出来，却确实会出现在文档里（粘贴进来的内容；在光标处把字号改回“默认”之后打的字）。
 * 取格式时不带它；比较“是不是已经是这个格式”时也当它不存在——不然刷一段看上去一模一样的文字，也会多出一步什么都看不出的改动。
 */
function meaningful(mark: Mark): boolean {
  if (mark.type.name !== 'textStyle') return true;
  return Object.values(mark.attrs).some((value) => value !== null && value !== undefined);
}

/** 一组标记是不是就是 marks 这个格式（marks 里已经没有空的 textStyle）。 */
function looksLike(current: readonly Mark[], marks: readonly Mark[]): boolean {
  return Mark.sameSet(current.filter(meaningful), marks);
}

/** from 到 to 之间第一段文字的标记；中间没有文字就是 null。 */
function firstTextMarks(doc: PMNode, from: number, to: number): readonly Mark[] | null {
  let found: readonly Mark[] | null = null;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (node.isText) found = node.marks;
    return !node.isInline;
  });
  return found;
}

/** from 到 to 碰到的第一段的对齐方式。 */
function firstAlign(doc: PMNode, from: number, to: number): Align | null {
  let found: Align | null = null;
  doc.nodesBetween(from, to, (node) => {
    if (found !== null) return false;
    if (node.type.name !== 'paragraph') return true;
    if (isAlign(node.attrs.textAlign)) found = node.attrs.textAlign;
    return false;
  });
  return found;
}

/**
 * 取下当前选区的格式。
 * 没有选区：光标处“接下来输入的文字”会用的格式（工具栏上显示的就是它）。
 * 有选区：选区里各处格式不一样时，以第一个字为准（和 Word 一样）。
 */
export function pickFormat(state: EditorState): PaintFormat {
  const { selection, doc } = state;
  const { from, to, empty, $from } = selection;
  const marks = empty ? (state.storedMarks ?? $from.marks()) : (firstTextMarks(doc, from, to) ?? $from.marks());
  return {
    marks: marks.filter(meaningful),
    align: wholeParagraphs(selection) ? firstAlign(doc, from, to) : null,
  };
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

/** 让 from 到 to 之间的文字的标记正好是 marks。本来就是这个格式的那些部分不去动（不留下多余的步骤）。 */
function setMarks(tr: Transaction, from: number, to: number, marks: readonly Mark[]): void {
  const spans: { from: number; to: number }[] = [];
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isInline) return true;
    if (!looksLike(node.marks, marks)) {
      const span = { from: Math.max(pos, from), to: Math.min(pos + node.nodeSize, to) };
      const last = spans.at(-1);
      if (last && last.to === span.from) last.to = span.to;
      else spans.push(span);
    }
    return false;
  });
  // 改标记不会挪动位置，所以可以先找齐、再逐段改。
  for (const span of spans) {
    tr.removeMark(span.from, span.to);
    for (const mark of marks) tr.addMark(span.from, span.to, mark);
  }
}

/**
 * 把一份格式刷到当前选区上：返回要执行的那一步；什么都不会变（本来就是这个格式）时返回 null。
 * 选区本身不动。
 */
export function paintTransaction(state: EditorState, format: PaintFormat): Transaction | null {
  const { selection, doc } = state;
  const tr = state.tr;
  const range = selection.empty ? wordAround(selection.$from) : { from: selection.from, to: selection.to };
  if (range) setMarks(tr, range.from, range.to, format.marks);

  const { align } = format;
  if (align !== null && wholeParagraphs(selection)) {
    doc.nodesBetween(selection.from, selection.to, (node, pos) => {
      if (node.type.name !== 'paragraph') return true;
      if (node.attrs.textAlign !== align) tr.setNodeAttribute(pos, 'textAlign', align);
      return false;
    });
  }

  // 没有刷到任何文字（空行、空白处）：接下来在这里输入的文字用这个格式。
  // 放在最后做：前面改段落的步骤会让“接下来用的格式”失效。
  if (!range && !looksLike(tr.storedMarks ?? tr.selection.$from.marks(), format.marks)) tr.setStoredMarks(format.marks);

  return tr.docChanged || tr.storedMarksSet ? tr : null;
}

// ---------------------------------------------------------------------------
// 鼠标：拿着刷子在正文里选中一处（或者点一下），松开时刷上去
// ---------------------------------------------------------------------------

/** 格式刷和正文里的鼠标之间的那点联系（由 EditorController 提供）。 */
export interface PainterHost {
  /** 鼠标在正文里按下了。返回 true 表示刷子正拿在手里：等这一下松开，就该刷了。 */
  press(): boolean;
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
          if (event.button !== 0 || !host.press()) return false;
          const win = view.dom.ownerDocument.defaultView;
          if (!win) return false;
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
        // 按在已有的选区上拖走：拖的是那段文字（拖放），不是在选新的范围，结束时也没有“松开”这个事件。这一下不算。
        dragstart() {
          forget?.();
          return false;
        },
      },
    },
  });
}
