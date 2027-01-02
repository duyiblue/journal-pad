/**
 * 物体：正文里独占一行的图片、表格、聊天记录（以后还会有别的）。所有物体共用这里的一套规则，每一种只管自己的主体
 * （image.ts、table.ts、chat.ts）。
 *
 * 文档里，一个物体是一个 figure 节点：
 *
 *   figure（align：left / center / right；width：null 是自动大小，否则是 100% 缩放下的宽度，单位像素）
 *   ├─ 主体：image、table、chat……（节点组 figureBody）
 *   └─ caption：题注，一行行内文字；空着就是没有题注
 *
 * 规则（对每一种物体都一样）：
 *   1. 独占一行，只能放在正文的最外层（不能放进列表、别的物体里）；文字在它上面、下面，不绕在旁边。
 *   2. 插入在光标处（insertFigures）：光标在一段话中间，就从光标处把这段话（在列表里，连同列表）分开；插完光标到物体下面，
 *      接着写就行（里面要写字的，光标到第一个写字的地方）。光标在一个物体里时，放在（粘贴到）那个物体后面。
 *   3. 点图片、点别的主体左上角的小方块，就选中整个物体；选中之后删除、复制、剪切、拖动，都连题注一起。
 *   4. 对齐用工具栏上的左、中、右（“两端对齐”对物体没有意义）；新物体居中。题注跟着物体对齐。
 *   5. 大小：默认自动（图片按原大小，表格和正文一样宽，聊天记录像手机屏幕那么宽），拖四个角上的把手改宽度，双击把手回到自动；
 *      不管窗口多窄、放大多少，都不会超出正文那一栏。
 *   6. 题注：没写就什么都不显示；选中物体（或者光标在它里面）时下面出现“添加题注”，点一下就能写。
 *      题注是普通的文字：能设格式，能检索到，算字数。在题注里按回车，就到物体下面接着写正文。
 *   7. 键盘：方向键碰到物体先选中它；选中时再往下（往右）按一下是进去（表格进第一格，聊天记录进名字，图片进题注），
 *      往上（往左）是出来；从物体里往回走到头，又是选中它。选中物体时按回车，在它下面另起一段。
 *   8. 往物体里粘贴、拖放，从不把它拆开（fitPasted）：内容里有物体的，整个放到它后面（拖放的，放到它旁边）；只有文字的，
 *      就写在那里——题注里不管几段都写进题注，段与段之间换行；表格的格子里，列表的一项成为一段。
 *   9. 没有主体，就不再是物体（dropHollow）：从上面的文字一直删到物体里面，只剩下题注的，题注成为一段文字。
 */

import { Node } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { GapCursor } from '@tiptap/pm/gapcursor';
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { cellAround, inSameTable } from '@tiptap/pm/tables';
import { ReplaceAroundStep } from '@tiptap/pm/transform';
import { Decoration, DecorationSet, type EditorProps, type EditorView, type NodeView, type ViewMutationRecord } from '@tiptap/pm/view';
import { t } from '../../../shared/i18n';
import { DEFAULT_ALIGN, isAlign, type Align } from '../../../shared/text';
import { formatStamp } from '../../../shared/time';
import { claimImage } from './images';

/** 物体的对齐方式。 */
export type FigureAlign = 'left' | 'center' | 'right';
export const FIGURE_ALIGNS: readonly FigureAlign[] = ['left', 'center', 'right'];

export function isFigureAlign(value: unknown): value is FigureAlign {
  return (FIGURE_ALIGNS as readonly unknown[]).includes(value);
}

/** 物体最窄能拖到多宽（像素，100% 缩放下）。 */
const MIN_WIDTH = 32;

// ---------------------------------------------------------------------------
// 在哪个物体里
// ---------------------------------------------------------------------------

export interface FigureRef {
  pos: number;
  node: PMNode;
}

/** 独占一行、只能放在正文最外层的：物体，还有横线（rule.ts）。列表、别的物体里都放不进。 */
export function standsAlone({ type }: PMNode): boolean {
  return type.name === 'figure' || type.name === 'horizontalRule';
}

/** 文档里某个位置所在的物体（物体只在最外层，所以看第一层就够了）；不在物体里是 null。 */
export function figureOf($pos: ResolvedPos): FigureRef | null {
  if ($pos.depth < 1) return null;
  const node = $pos.node(1);
  return node.type.name === 'figure' ? { pos: $pos.before(1), node } : null;
}

/** 选区所在（或者选中的）那个物体：选区两头都在它里面才算。 */
export function figureAt(selection: Selection): FigureRef | null {
  if (selection instanceof NodeSelection && selection.node.type.name === 'figure') return { pos: selection.from, node: selection.node };
  const fig = figureOf(selection.$from);
  return fig && selection.to <= fig.pos + fig.node.nodeSize ? fig : null;
}

/** 光标（或选区）在题注里。 */
export function inCaption(selection: Selection): boolean {
  return selection.$from.parent.type.name === 'caption' && selection.$to.parent === selection.$from.parent;
}

/**
 * 选区在一张表格里：粘贴的格子可以一格对一格地放（prosemirror-tables）。两头都在这张表格的格子里才算，它自己只看一头：
 * 从正文拖着选进第一格的，那样放会把没选中的邻格盖掉，选中的字反倒留着。
 */
export function inOneTable({ selection: { $anchor, $head } }: EditorState): boolean {
  const [a, b] = [cellAround($anchor), cellAround($head)];
  return !!a && !!b && inSameTable(a, b);
}

/** 对齐按钮现在管的是哪个物体：选中了它，或者光标在它里面。表格的格子里是一段段文字，各有各的对齐，不算；都不是就是 null。 */
export function alignedFigure(selection: Selection): FigureRef | null {
  const { $from } = selection;
  return $from.depth > 1 && $from.node(2).type.name === 'table' ? null : figureAt(selection);
}

/** 选区碰到了物体、横线：在它里面、选中了它，或者跨过了它。 */
export function touchesFigure({ $from, to }: Selection): boolean {
  let found = false;
  $from.doc.nodesBetween($from.pos, to, (node) => {
    found ||= standsAlone(node);
    return false;
  });
  return found;
}

/** pos 前面最近的一段（最外层的段落，或者列表里的最后一段）的对齐方式；没有就是默认对齐。物体里的段落（表格）不算。 */
export function alignBefore(doc: PMNode, pos: number): Align {
  const $pos = doc.resolve(pos);
  for (let i = $pos.index(0) - 1; i >= 0; i--) {
    let node: PMNode | null = doc.child(i);
    if (node.type.name === 'figure') continue;
    while (node && node.type.name !== 'paragraph') node = node.lastChild;
    if (node && isAlign(node.attrs.textAlign)) return node.attrs.textAlign;
  }
  return DEFAULT_ALIGN;
}

// ---------------------------------------------------------------------------
// 插入
// ---------------------------------------------------------------------------

/**
 * 要在 $at 处放物体，从哪儿断开它外面的几层（段落、列表的一项、列表）：$at 在一段的末尾，就是这一段后面；那里又是列表一项的末尾，
 * 就是这一项后面……一层层往外找；在开头也一样。断在这样的地方，不会多出一个空的段落、空的项目符号。
 * 空着的一段算末尾。最外层的空行不一样：物体放在它前面，它就是物体下面的那个空行。
 */
function gapAt($at: ResolvedPos): ResolvedPos {
  const { doc, depth, parent } = $at;
  const emptyLine = depth === 1 && parent.content.size === 0;
  let $gap = $at;
  while (!emptyLine && $gap.depth > 0 && $gap.parentOffset === $gap.parent.content.size) $gap = doc.resolve($gap.after());
  while ($gap.depth > 0 && $gap.parentOffset === 0) $gap = doc.resolve($gap.before());
  return $gap;
}

/**
 * 把一个或几个物体（或者一条横线）放进正文，返回要执行的那一步（独立成一步撤销由调用方负责），以及物体放在了哪儿（第一个物体的位置）。
 * at：放在哪儿，省略就是选区所在的地方。
 *   - 在一段话中间：从这里把这段话分开，物体放在两半中间，光标在后半段开头——接着写的就是原来光标后面的那些字；
 *   - 在一段的开头：物体放在这一段前面，光标还在这一段开头；
 *   - 在一段的末尾、空行上：物体放在这一段后面，光标到物体下面的一个空行上（下面本来就是空行就用它，不然新起一行）；
 *   - 在列表里：列表也从这里断开，每一项还是原来的第几级。上一级的字留在了物体上面的，下面用空着的一项顶着；
 *   - 在一个物体里（题注、表格里），或者选中了一样东西：放在它后面。
 */
export function insertFigures(state: EditorState, figures: readonly PMNode[], at?: number): { tr: Transaction; at: number } {
  const tr = state.tr;
  const { doc, selection } = state;
  const $at = doc.resolve(at ?? (selection instanceof NodeSelection ? selection.to : selection.from));
  const host = figureOf($at);
  const $gap = host ? doc.resolve(host.pos + host.node.nodeSize) : gapAt($at);
  // 物体只能放在最外层：$gap 外面有几层，编辑器就从这里断开几层；后半边的列表项里要是没了自己的那段字，它会补上一段空的
  tr.insert($gap.pos, Fragment.from(figures));
  const insertAt = $gap.pos + $gap.depth;

  // 光标放到物体下面
  let after = insertAt;
  for (const f of figures) after += f.nodeSize;
  const next = tr.doc.resolve(after).nodeAfter;
  if (!host && $at.parent.isTextblock && $at.parentOffset < $at.parent.content.size) {
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map($at.pos))); // 原来光标后面的那些字，现在在哪儿
  } else if (next?.type.name === 'paragraph' && next.content.size === 0) {
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  } else {
    const align = $at.parent.type.name === 'paragraph' && isAlign($at.parent.attrs.textAlign) ? $at.parent.attrs.textAlign : alignBefore(tr.doc, insertAt);
    tr.insert(after, state.schema.nodes.paragraph!.create({ textAlign: align }));
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
  }
  if (state.storedMarks) tr.ensureMarks(state.storedMarks);
  return { tr: tr.scrollIntoView(), at: insertAt };
}

/** 在物体后面另起一段（选中物体时按回车、在题注里按回车），光标放过去。 */
export function paragraphAfter(state: EditorState, fig: FigureRef): Transaction {
  const at = fig.pos + fig.node.nodeSize;
  const tr = state.tr.insert(at, state.schema.nodes.paragraph!.create({ textAlign: alignBefore(state.doc, fig.pos) }));
  return tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView();
}

/** 删掉光标所在的整个物体（连同题注）。 */
export function deleteFigure(state: EditorState): Transaction | null {
  const fig = figureAt(state.selection);
  return fig && state.tr.setSelection(NodeSelection.create(state.doc, fig.pos)).deleteSelection().scrollIntoView();
}

/** 把一步编辑独立成一步撤销：它不并进前面的输入，后面的输入也不并进它。 */
export function dispatchStep(view: EditorView, tr: Transaction): void {
  view.dispatch(closeHistory(tr));
  view.dispatch(closeHistory(view.state.tr));
}

// ---------------------------------------------------------------------------
// 主体上的控件：选中整个物体的小方块，拖动改大小的把手
// ---------------------------------------------------------------------------

/** 主体的视图用它找自己所在的物体现在在文档里的位置（getPos 是编辑器给这个视图的）；视图已经不在了是 null。 */
export function figurePosOf(view: EditorView, getPos: () => number | undefined): () => number | null {
  return () => {
    const pos = getPos();
    return pos === undefined ? null : (figureOf(view.state.doc.resolve(pos))?.pos ?? null);
  };
}

/**
 * 在物体主体（body）的左上角放一个小方块：点它选中整个物体（连同题注），就可以删除、复制、拖走、改对齐。
 * 给里面能写字的主体用（点在它里面是放光标）；图片点它自己就是选中。tip：鼠标停在小方块上时的说明。
 */
export function addGrip(view: EditorView, body: HTMLElement, figurePos: () => number | null, tip: () => string): void {
  const grip = document.createElement('span');
  grip.className = 'jp-grip';
  grip.contentEditable = 'false';
  grip.addEventListener('mouseenter', () => (grip.title = tip()));
  grip.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const pos = figurePos();
    if (pos === null) return;
    view.focus();
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  });
  body.prepend(grip);
}

/**
 * 在物体主体（body）的四个角上放拖动改大小的把手（选中物体时才显示，见样式表）。
 * 拖的过程中只改页面上的宽度；松手才改文档，独立成一步撤销。双击把手：回到自动大小。
 * figurePos：这个主体所在的物体现在在哪儿（见 figurePosOf）。minWidth：最窄能拖到多宽。
 * 返回一个函数：主体的视图销毁时调用，正拖着的话就此作罢。
 */
export function addResizeHandles(view: EditorView, body: HTMLElement, figurePos: () => number | null, minWidth = MIN_WIDTH): () => void {
  let abort: (() => void) | null = null;

  const commit = (width: number | null): void => {
    const pos = figurePos();
    const fig = pos === null ? null : view.state.doc.nodeAt(pos);
    if (!view.editable || pos === null || fig?.type.name !== 'figure' || fig.attrs.width === width) return;
    dispatchStep(view, view.state.tr.setNodeAttribute(pos, 'width', width));
  };

  const start = (event: MouseEvent, corner: string): void => {
    if (event.button !== 0 || !view.editable) return;
    const pos = figurePos();
    const fig = pos === null ? null : view.state.doc.nodeAt(pos);
    const figDom = body.closest<HTMLElement>('.jp-figure');
    if (fig?.type.name !== 'figure' || !figDom) return;
    event.preventDefault();
    event.stopPropagation();
    // 页面是用 CSS zoom 缩放的：鼠标走的是屏幕上的像素，宽度要按 100% 缩放来记。
    const zoom = body.currentCSSZoom || 1;
    const startWidth = body.getBoundingClientRect().width / zoom;
    const maxWidth = figDom.getBoundingClientRect().width / zoom;
    // 居中的物体两边一起变：拖一个角走多少，宽度就变两倍，把手才一直跟着鼠标。
    const factor = (corner.endsWith('e') ? 1 : -1) * (fig.attrs.align === 'center' ? 2 : 1);
    const startX = event.clientX;
    let width = Math.round(startWidth);
    const move = (e: MouseEvent): void => {
      width = Math.round(Math.min(maxWidth, Math.max(minWidth, startWidth + (factor * (e.clientX - startX)) / zoom)));
      figDom.style.setProperty('--fig-width', `${width}px`);
    };
    const finish = (apply: boolean): void => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      abort = null;
      if (apply) commit(width);
    };
    const up = (): void => finish(true);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    abort = () => finish(false);
  };

  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('span');
    handle.className = `jp-handle jp-handle-${corner}`;
    handle.contentEditable = 'false';
    handle.dataset.corner = corner;
    handle.addEventListener('mouseenter', () => (handle.title = t().figure.resizeTip));
    handle.addEventListener('mousedown', (e) => start(e, corner));
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      commit(null);
    });
    body.appendChild(handle);
  }
  return () => abort?.();
}

/** 事件是不是落在物体自己的控件（拖动的把手、左上角的小方块）上：编辑器不该再拿它当成点在文字上。 */
export function onFigureControl(event: Event): boolean {
  const target = event.target as Element | null;
  return !!target?.closest?.('.jp-handle, .jp-grip');
}

// ---------------------------------------------------------------------------
// 复制、粘贴
// ---------------------------------------------------------------------------

/**
 * 复制的只是一个物体里的一部分（一格里的几个字、几句话、题注里的一截）：它的主体（题注）里的这一部分。别的内容：null。
 * 这样的内容在剪贴板上也套着外面的 figure，只是不齐全：主体和题注少了一样。
 */
function partOfFigure({ content }: Slice): PMNode | null {
  const figure = content.childCount === 1 && content.firstChild!.type.name === 'figure' ? content.firstChild! : null;
  return figure?.childCount === 1 ? figure.firstChild : null;
}

/**
 * 内容里的一段段文字，不管套在列表、格子、题注里多深，都成为普通的段落。没有套着段落的散字也算：连着的几个是一段。
 * beside：要放到一个物体的旁边去，所以列表和物体（单独的一张表格也是）都留着。
 */
function paragraphsIn(content: Fragment, beside = false): PMNode[] {
  const { paragraph, figure, table } = content.firstChild?.type.schema.nodes ?? {};
  const out: (PMNode | PMNode[])[] = []; // 一段，或者要成为一段的那些字：攒齐了再做成一段，几万个散字一个个接上去要接很久
  let loose: PMNode[] | null = null; // 正在攒的散字
  content.descendants((node) => {
    if (!node.isInline) loose = null;
    else if (loose) loose.push(node);
    else out.push((loose = [node]));
    if (node.isTextblock) out.push(node.type === paragraph ? node : [...node.children]);
    else if (beside && !node.isInline) out.push(node.type === table ? figure!.createAndFill(null, whole(node))! : whole(node));
    return !beside && !node.isTextblock;
  });
  return out.map((line) => (Array.isArray(line) ? paragraph!.create(null, line) : line));
}

/** 只要里面的一段段文字，表格、列表都不要了。 */
export function textOnly(slice: Slice): Slice {
  return reopen(slice, paragraphsIn(slice.content));
}

/** slice 里的内容换成了 nodes：两头还照原来那样和粘贴处的字接上，只是物体接不上，它总是单独的一个。 */
export function reopen(slice: Slice, nodes: readonly PMNode[]): Slice {
  const content = Fragment.from(nodes);
  const most = Slice.maxOpen(content, false);
  return new Slice(content, Math.min(slice.openStart, most.openStart), Math.min(slice.openEnd, most.openEnd));
}

/** 从一个物体、一个列表的中间开始（到中间结束）复制的，不齐全：缺的主体、题注，列表里上一级自己的那段字，都补上空的。 */
function whole(node: PMNode): PMNode {
  return node.isTextblock || node.isLeaf ? node : node.type.createAndFill(node.attrs, node.children.map(whole))!;
}

/**
 * 把复制的内容理成一段段文字和一个个完整的物体。从一个物体里面开始（到里面结束）复制的，那个物体不齐全：
 * 只剩题注的、只是它里面几个字的，就是文字；别的补齐，成为完整的一个。
 */
function tidy(slice: Slice): Slice {
  const part = partOfFigure(slice);
  const nodes = slice.content.content.flatMap((node) => {
    if (node.type.name !== 'figure') return node;
    return part || node.firstChild?.type.name === 'caption' ? paragraphsIn(node.content) : whole(node);
  });
  return reopen(slice, nodes);
}

/**
 * 粘贴、拖放的内容，换成放的地方（$pos）装得下的样子。装不下的话，编辑器会把 $pos 所在的物体从那里拆成两个。
 *   - 从聊天记录里复制的几句：放进一句话里，还是一句一句的，各是谁说的不变（见 chat.ts 的 pasteMessages；名字不是一句话，不带进来）；
 *     放到聊天记录外面，是一段新的聊天记录。
 *   - 别的内容里有物体（放进题注的一张表格、后面还跟着别的表格也算）：$pos 在物体里的话，整个放到那个物体旁边（粘贴见 pasteAfterFigure）。
 *   - 只有文字：放进题注、一句话里，不管几段都写在里面，段与段之间换行；放进名字里，连成一行；
 *     放进格子里，一段还是一段，列表的一项成为一段（复制的是格子的不改：prosemirror-tables 一格对一格地放）。
 */
export function fitPasted(pasted: Slice, $pos: ResolvedPos): Slice {
  const { schema } = $pos.doc.type;
  const { figure, caption, table, chat, chatName, chatMessage, hardBreak } = schema.nodes;
  const place = $pos.parent.type;
  const closed = (nodes: Fragment | readonly PMNode[]): Slice => new Slice(Fragment.from(nodes), 0, 0);
  const object = (body: PMNode): Slice => closed([figure!.createAndFill(null, body)!]);

  const part = partOfFigure(pasted);
  if (part?.type.name === 'chat' && part.childCount > 1 && place !== chatName) {
    if (place === chatMessage) return closed(part.children.filter((line) => line.type === chatMessage));
    return object(chat!.createAndFill(null, part.content)!);
  }
  // 选中的字跨了几格的，也是一张表格
  if (part?.type.name === 'table' && (part.childCount > 1 || part.firstChild!.childCount > 1)) pasted = closed([part]);
  const { firstChild: only, childCount } = pasted.content;
  if (place === caption && childCount === 1 && only!.type === table) return object(only!);

  const slice = tidy(pasted);
  const first = slice.content.firstChild;
  if (!first || !figureOf($pos)) return slice;
  if (slice.content.content.some((node) => standsAlone(node) || (node.type === table && slice.content.childCount > 1))) return closed(paragraphsIn(slice.content, true));
  if (place === caption || place === chatMessage || place === chatName) {
    const lines = paragraphsIn(slice.content).map((p) => p.content).filter((line) => line.size > 0);
    const inline = lines.flatMap((line, i) => (i ? [hardBreak!.create(), ...line.content] : line.content));
    return closed(place === chatName ? inline.map((n) => (n.type === hardBreak ? schema.text(' ') : n)) : inline);
  }
  return first.isInline || first.type.spec.tableRole ? slice : textOnly(slice);
}

/**
 * 光标（选区的两头）在一个物体里，粘贴的内容里又有物体：物体里放不下物体，都放到它后面。不是这种情况：null。
 * 单独的一张表格（没有套着 figure）也是物体；只有光标在格子里时不是，留给 prosemirror-tables 一格对一格地放。
 */
export function pasteAfterFigure(state: EditorState, slice: Slice): Transaction | null {
  const host = figureOf(state.selection.$from);
  const isObject = (node: PMNode): boolean => standsAlone(node) || (node.type.name === 'table' && !inOneTable(state));
  if (!host || figureOf(state.selection.$to)?.pos !== host.pos || !slice.content.content.some(isObject)) return null;
  const tr = state.tr.deleteSelection();
  const at = tr.mapping.map(host.pos + host.node.nodeSize);
  const before = tr.steps.length;
  tr.replace(at, at, slice);
  // 光标到粘贴的内容末尾；最后是一个物体的，到它下面
  const end = tr.doc.resolve(tr.mapping.slice(before).map(at));
  return tr.setSelection(Selection.near(end, isObject(slice.content.lastChild!) ? 1 : -1)).scrollIntoView();
}

/**
 * 拖放里不能照编辑器自己的办法放的几种（slice 是换成了放的地方装得下的样子，见 fitPasted；move：是挪过去，不是按着 ⌥ 复制）。返回 true：都做完了。
 *   - 挪到它自己里面：就是没有挪，什么都不动。编辑器会先删掉、再从那里把段落分开放回去，段落就重新拼过了；
 *   - 要挪的字有一些那里放不进去（对方的名字放不进一句话里）：不挪，不然那几个字就没了；
 *   - 放在物体的空当里（聊天记录、表格两边的空白，标着时间的那一行）：放到物体下面。编辑器会从那里把物体拆成两个。
 */
function dropBeside(view: EditorView, { clientX, clientY }: DragEvent, slice: Slice, move: boolean): boolean {
  const { tr } = view.state;
  const dragging = view.dragging as { slice: Slice; node?: Selection } | null;
  const dragged = dragging?.node ?? tr.selection; // 按住物体的边线就拖起来的，选中的不是它
  const at = view.posAtCoords({ left: clientX, top: clientY })!.pos;
  const letters = ({ content }: Slice): number => content.textBetween(0, content.size).length;
  if (move && ((at >= dragged.from && at <= dragged.to) || letters(slice) < letters(dragging!.slice))) return true;
  const $at = tr.doc.resolve(at);
  const host = figureOf($at);
  if (!host || !slice.size || $at.parent.inlineContent || /cell/.test($at.parent.type.spec.tableRole ?? '')) return false;
  if (move) dragged.replace(tr);
  const below = tr.mapping.map(host.pos + host.node.nodeSize);
  const before = tr.steps.length;
  tr.replace(below, below, slice);
  view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.slice(before).map(below)), -1)).scrollIntoView().setMeta('uiEvent', 'drop'));
  view.focus();
  return true;
}

/** 执行一步粘贴，记号和编辑器自己粘贴时的一样（对齐、TipTap 的粘贴规则都看它）。null 是没有要做的，返回 false。 */
export function dispatchPaste(view: EditorView, tr: Transaction | null): boolean {
  if (tr) view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste'));
  return tr !== null;
}

/** 行内的叶子节点（引用、硬换行）在纯文字里写成什么：用它自己的 renderText（TipTap 把它放在节点规格的 toText 上）。 */
export function leafText(leaf: PMNode): string {
  const toText = (leaf.type.spec as { toText?: (props: { node: PMNode }) => string }).toText;
  return toText ? toText({ node: leaf }) : '';
}

/**
 * 一个物体复制到别的软件里是什么样的纯文字：表格一行一行，格子之间用制表符隔开（贴进电子表格就是一格一格的）；
 * 聊天记录一句一行，前面写着是谁说的（“小林：到了吗”“我：到了”），标着日期和时间的，写在它上面一行；题注单独一行；图片本身没有文字。
 * 只复制了物体里的一部分（几个格子里的几个字、一句话里的几个字）时，就是那一部分的字；复制了几句话，每一句前面也写着是谁说的。
 */
export function figureText(node: PMNode, from: number, to: number): string {
  if (from >= to) return ''; // 光标在物体里，拖的却是别的东西：TipTap 照样拿着空的选区来问
  const part = node.cut(from, to);
  const body = part.firstChild!;
  const isChat = body.type.name === 'chat';
  if (part !== node && !(isChat && body.childCount > 1)) return node.textBetween(from, to, '\n', leafText);
  const textOf = (n: PMNode): string => n.textBetween(0, n.content.size, ' ', leafText);
  const lines: string[] = [];
  if (body.type.name === 'table') body.forEach((row) => lines.push(row.children.map(textOf).join('\t')));
  if (isChat) {
    const { me, them } = t().chat;
    const name = textOf(node.firstChild!.firstChild!);
    // 对方一句话也没说，名字就没有哪一句带得上：单独写一行
    if (part === node && name && !body.children.some((line) => line.attrs.side === 'them' && line.content.size)) lines.push(name);
    body.forEach((line) => {
      if (line.type.name !== 'chatMessage' || !line.content.size) return;
      if (line.attrs.time) lines.push(formatStamp(line.attrs.time, false));
      lines.push(t().common.colon(line.attrs.side === 'me' ? me : name || them, textOf(line)));
    });
  }
  const caption = part.lastChild!;
  if (caption.type.name === 'caption' && caption.content.size) lines.push(textOf(caption));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

/** 文档：最外层是一段段文字（段落、列表）、物体和横线。 */
export const Doc = Node.create({
  name: 'doc',
  topNode: true,
  content: '(block | figure | horizontalRule)+',
});

class FigureView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;

  constructor(private node: PMNode) {
    this.dom = this.contentDOM = document.createElement('figure');
    this.dom.className = 'jp-figure';
    this.render();
  }

  private render(): void {
    const { align, width } = this.node.attrs;
    this.dom.dataset.align = isFigureAlign(align) ? align : 'center';
    this.dom.dataset.kind = this.node.firstChild?.type.name ?? '';
    if (typeof width === 'number') this.dom.style.setProperty('--fig-width', `${width}px`);
    else this.dom.style.removeProperty('--fig-width');
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  ignoreMutation(m: ViewMutationRecord): boolean {
    return m.type === 'attributes' && m.target === this.dom;
  }
}

export const Figure = Node.create({
  name: 'figure',
  content: 'figureBody caption',
  isolating: true,
  selectable: true,
  draggable: true,
  allowGapCursor: false,
  // 方向键、回车要先于表格（table.ts）和列表处理（见 figureKeys）
  priority: 200,

  addAttributes() {
    return {
      align: {
        default: 'center',
        validate: 'string',
        parseHTML: (el: HTMLElement) => (isFigureAlign(el.dataset.align) ? el.dataset.align : 'center'),
        renderHTML: (attrs: Record<string, unknown>) => ({ 'data-align': attrs.align }),
      },
      width: {
        default: null,
        validate: 'number|null',
        parseHTML: (el: HTMLElement) => {
          const w = Number(el.dataset.width);
          return Number.isFinite(w) && w >= MIN_WIDTH ? Math.round(w) : null;
        },
        renderHTML: (attrs: Record<string, unknown>) => (typeof attrs.width === 'number' ? { 'data-width': attrs.width } : {}),
      },
    };
  },

  // 只认这个软件自己复制出去的物体；主体是图片的，那张图还得是这个窗口里复制出去的（见 images.ts 的 claimImage）。
  // 别的 <figure>（网页上的、别的窗口来的）照里面的东西各自处理：图片丢掉，题注成为一段文字。
  parseHTML() {
    return [
      {
        tag: 'figure[data-jp-figure]',
        getAttrs: (el: HTMLElement) => {
          const img = el.querySelector('img[data-jp-image]');
          return !img || claimImage(img.getAttribute('data-jp-image')) ? null : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['figure', { 'data-jp-figure': '', ...HTMLAttributes }, 0];
  },

  // TipTap 把复制的范围（range）也传进来，只是没写进类型里；没有的话就是整个物体。
  renderText(props) {
    const { node, pos } = props;
    const range = (props as { range?: { from: number; to: number } }).range ?? { from: pos, to: pos + node.nodeSize };
    return figureText(node, Math.max(0, range.from - pos - 1), Math.min(node.content.size, range.to - pos - 1));
  },

  addNodeView() {
    return ({ node }) => new FigureView(node);
  },

  addKeyboardShortcuts() {
    const view = (): EditorView => this.editor.view;
    return {
      ArrowUp: () => arrow(view(), -1, 'up'),
      ArrowDown: () => arrow(view(), 1, 'down'),
      ArrowLeft: () => arrow(view(), -1, 'left'),
      ArrowRight: () => arrow(view(), 1, 'right'),
      Enter: () => enter(view()),
      Backspace: () => holdEdge(view(), -1),
      Delete: () => holdEdge(view(), 1),
    };
  },

  addProseMirrorPlugins() {
    return [figurePlugin()];
  },
});

class CaptionView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;

  constructor(private node: PMNode) {
    this.dom = this.contentDOM = document.createElement('figcaption');
    this.render();
  }

  private render(): void {
    this.dom.classList.toggle('is-empty', this.node.content.size === 0);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }

  ignoreMutation(m: ViewMutationRecord): boolean {
    return m.type === 'attributes' && m.target === this.dom;
  }
}

export const Caption = Node.create({
  name: 'caption',
  content: 'inline*',
  isolating: true,
  parseHTML() {
    return [{ tag: 'figcaption', context: 'figure/' }];
  },
  renderHTML() {
    return ['figcaption', 0];
  },
  addNodeView() {
    return ({ node }) => new CaptionView(node);
  },
});

// ---------------------------------------------------------------------------
// 键盘
// ---------------------------------------------------------------------------

/**
 * 从物体的边上（最外层的 pos）往 dir 那边走出去，落到哪儿：走进了另一个物体就选中它；
 * 什么都没有了（文档开头、末尾）就是物体旁边的间隙光标，在那里打字就是在物体前面（后面）另起一段。
 */
function beyond(state: EditorState, pos: number, dir: -1 | 1): Selection {
  const $pos = state.doc.resolve(pos);
  const next = Selection.findFrom($pos, dir);
  if (!next) return new GapCursor($pos);
  const fig = figureOf(next.$from);
  return fig ? NodeSelection.create(state.doc, fig.pos) : next;
}

/** 方向键（规则见文件开头第 7 条）。处理了就返回 true；其余的（文字里移动、表格里换格）留给编辑器和表格自己。 */
function arrow(view: EditorView, dir: -1 | 1, key: 'up' | 'down' | 'left' | 'right'): boolean {
  const { state } = view;
  const sel = state.selection;
  const move = (next: Selection | null): boolean => {
    if (next) view.dispatch(state.tr.setSelection(next).scrollIntoView());
    return true;
  };

  if (sel instanceof NodeSelection && sel.node.type.name === 'figure') {
    if (dir > 0) return move(Selection.findFrom(state.doc.resolve(sel.from + 1), 1, true));
    return move(beyond(state, sel.from, -1));
  }
  if (!(sel instanceof TextSelection) || !sel.empty || !view.endOfTextblock(key)) return false;

  const $head = sel.$head;
  const here = figureOf($head);
  const edge = dir > 0 ? $head.after() : $head.before();
  const next = Selection.findFrom(state.doc.resolve(edge), dir);
  const there = next ? figureOf(next.$from) : null;
  if (here && there?.pos === here.pos) return false; // 物体里面走动（表格里换格、从表格进题注）
  if (here && dir < 0) return move(NodeSelection.create(state.doc, here.pos)); // 往回走到头：选中这个物体
  if (there) return move(NodeSelection.create(state.doc, there.pos)); // 碰到一个物体：先选中它
  return false;
}

/** 回车：选中物体时、光标在题注里时，在物体下面另起一段。 */
function enter(view: EditorView): boolean {
  const { state } = view;
  const fig = figureAt(state.selection);
  if (!fig || !(state.selection instanceof NodeSelection || inCaption(state.selection))) return false;
  view.dispatch(paragraphAfter(state, fig));
  return true;
}

/**
 * 退格键在题注、表格格子的开头，删除键在末尾：什么都不做。
 * 不拦下来的话，编辑器没有可做的事，就交给浏览器自己删——它会去动物体的结构（比如把图片删掉一半）。
 */
function holdEdge(view: EditorView, dir: -1 | 1): boolean {
  const sel = view.state.selection;
  if (!(sel instanceof TextSelection) || !sel.empty || !figureOf(sel.$from)) return false;
  const $pos = sel.$from;
  const atEdge = dir < 0 ? $pos.parentOffset === 0 : $pos.parentOffset === $pos.parent.content.size;
  if (!atEdge) return false;
  if ($pos.parent.type.name === 'caption') return true;
  // 表格格子里：只拦第一段的开头、最后一段的末尾（再往外就出了这一格）；格子里段落之间照常合并。
  const index = $pos.index(-1);
  return dir < 0 ? index === 0 : index === $pos.node(-1).childCount - 1;
}

// ---------------------------------------------------------------------------
// 插件：哪个物体正“在用”、正在放进来的图片、点图片选中物体、往物体里粘贴物体、没了主体的物体
// ---------------------------------------------------------------------------

const figureKey = new PluginKey<DecorationSet>('jpFigure');

type PendingMeta = { add: { token: number; pos: number } } | { remove: number } | { clear: true };

/** 在 pos 处放一个“正在放入图片…”的标记（不改文档，不进撤销历史），它会跟着之后的编辑挪动。 */
export function markPending(tr: Transaction, token: number, pos: number): Transaction {
  return tr.setMeta(figureKey, { add: { token, pos } } satisfies PendingMeta).setMeta('addToHistory', false);
}

/** 去掉一个“正在放入”的标记。 */
export function unmarkPending(tr: Transaction, token: number): Transaction {
  return tr.setMeta(figureKey, { remove: token } satisfies PendingMeta).setMeta('addToHistory', false);
}

/** 这个标记现在在哪儿；已经没有了（那里的文字被删了、离开过这篇文章）是 null。 */
export function pendingAt(state: EditorState, token: number): number | null {
  const found = figureKey.getState(state)?.find(undefined, undefined, (spec: { token?: number }) => spec.token === token);
  return found?.[0]?.from ?? null;
}

/** 去掉一份编辑状态里所有“正在放入”的标记。文章被切走、状态暂存起来之前调用：那些图片不会再放进这一篇了。 */
export function stripPending(state: EditorState): EditorState {
  if (!figureKey.getState(state)?.find().length) return state;
  return state.apply(state.tr.setMeta(figureKey, { clear: true } satisfies PendingMeta).setMeta('addToHistory', false));
}

function pendingWidget(): HTMLElement {
  const el = document.createElement('span');
  el.className = 'jp-pending';
  el.textContent = t().figure.inserting;
  return el;
}

/** 正“在用”的物体（选中了它，或者光标在它里面）：加上标记；它的题注空着的话，显示“添加题注”。 */
function activeDecorations(state: EditorState): Decoration[] {
  const fig = figureAt(state.selection);
  if (!fig) return [];
  const out = [Decoration.node(fig.pos, fig.pos + fig.node.nodeSize, { class: 'jp-figure-active' })];
  const caption = fig.node.lastChild!;
  if (caption.content.size === 0) {
    const at = fig.pos + fig.node.nodeSize - 1 - caption.nodeSize;
    out.push(Decoration.node(at, at + caption.nodeSize, { 'data-placeholder': t().figure.addCaption }));
  }
  return out;
}

/** 点在 inside 处（见 posAtCoords）的节点上，选中的是哪一整个：图片所在的物体，横线。点别的不选中什么，是 null。 */
export function pickedAt(doc: PMNode, inside: number): number | null {
  const name = inside < 0 ? undefined : doc.nodeAt(inside)?.type.name;
  if (name === 'image') return figureOf(doc.resolve(inside))!.pos;
  return name === 'horizontalRule' ? inside : null;
}

/**
 * 没了主体的物体：选区从上面的文字一直到物体里面，删掉（换成别的内容）之后可能只剩下题注，编辑器会补一张空的图片（没有 id）凑成物体。
 * 题注成为一段文字；题注空着、光标也不在里面的，整个去掉。
 */
function dropHollow(state: EditorState): Transaction | null {
  const { doc, schema, selection, tr } = state;
  doc.forEach((node, pos) => {
    if (node.firstChild?.type.name !== 'image' || node.firstChild.attrs.src) return;
    const from = tr.mapping.map(pos);
    const to = from + node.nodeSize;
    if (node.lastChild!.content.size === 0 && figureOf(selection.$from)?.pos !== pos) return tr.delete(from, to);
    // 只换掉外面的几层（figure、image、caption），里面的字和光标原地不动
    const paragraph = schema.nodes.paragraph!.create({ textAlign: alignBefore(tr.doc, from) });
    return tr.step(new ReplaceAroundStep(from, to, from + 3, to - 2, new Slice(Fragment.from(paragraph), 0, 0), 1));
  });
  return tr.docChanged ? tr : null;
}

function figurePlugin(): Plugin<DecorationSet> {
  const selectFigure = (view: EditorView, pos: number): void => {
    const sel = view.state.selection;
    if (!(sel instanceof NodeSelection && sel.from === pos)) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  };
  /** 点（双击、三击）图片：选中整个物体，而不是把光标放到旁边的题注里。 */
  const clickImage: EditorProps['handleClickOn'] = (view, _pos, node, nodePos, _event, direct) => {
    if (!direct || node.type.name !== 'image') return false;
    const fig = figureOf(view.state.doc.resolve(nodePos));
    if (fig) selectFigure(view, fig.pos);
    return true;
  };
  return new Plugin<DecorationSet>({
    key: figureKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const mapped = set.map(tr.mapping, tr.doc);
        const meta = tr.getMeta(figureKey) as PendingMeta | undefined;
        if (!meta) return mapped;
        if ('clear' in meta) return DecorationSet.empty;
        if ('remove' in meta) return mapped.remove(mapped.find(undefined, undefined, (spec: { token?: number }) => spec.token === meta.remove));
        return mapped.add(tr.doc, [Decoration.widget(meta.add.pos, pendingWidget, { token: meta.add.token, side: -1 })]);
      },
    },
    props: {
      decorations(state) {
        const pending = figureKey.getState(state)?.find() ?? [];
        const active = activeDecorations(state);
        return active.length || pending.length ? DecorationSet.create(state.doc, [...active, ...pending]) : null;
      },
      handleDOMEvents: {
        // 在图片、横线上按下鼠标：马上选中它（图片是整个物体，连同题注），这样按住就能拖走。
        mousedown(view, event) {
          if (event.button !== 0 || onFigureControl(event)) return false;
          const pos = pickedAt(view.state.doc, view.posAtCoords({ left: event.clientX, top: event.clientY })?.inside ?? -1);
          if (pos !== null) selectFigure(view, pos);
          return false;
        },
        // 按住物体旁边的空白拖它，拖的也是整个物体：先选中它。拖出去的纯文字，TipTap 是照选区写的，不管拖的是什么
        dragstart(view, { target }) {
          if (target instanceof Element && target.matches('.jp-figure')) selectFigure(view, view.posAtDOM(target, 0) - 1);
          return false;
        },
      },
      handleClickOn: clickImage,
      handleDoubleClickOn: clickImage,
      handleTripleClickOn: clickImage,
      handlePaste: (view, _event, slice) => dispatchPaste(view, pasteAfterFigure(view.state, slice)),
      handleDrop: dropBeside,
    },
    // 双击时，编辑器一按下就去选那里的词。图片上、图片旁边没有字，它也选，得到的是个不在文字里的光标，原来选中的就丢了。这样的不要
    filterTransaction: (tr) => !(tr.getMeta('pointer') && tr.selection instanceof TextSelection && !tr.selection.$from.parent.inlineContent),
    appendTransaction: (transactions, _oldState, state) => (transactions.some((t) => t.docChanged) ? dropHollow(state) : null),
  });
}
