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
 *   2. 插入在光标处（insertFigures）：光标在一段话中间，就从光标处把这段话分开；插完光标到物体下面，接着写就行
 *      （里面要写字的，光标到第一个写字的地方）。光标在一个物体里时，放在（粘贴到）那个物体后面。
 *   3. 点图片、点别的主体左上角的小方块，就选中整个物体；选中之后删除、复制、剪切、拖动，都连题注一起。
 *   4. 对齐用工具栏上的左、中、右（“两端对齐”对物体没有意义）；新物体居中。题注跟着物体对齐。
 *   5. 大小：默认自动（图片按原大小，表格和正文一样宽，聊天记录像手机屏幕那么宽），拖四个角上的把手改宽度，双击把手回到自动；
 *      不管窗口多窄、放大多少，都不会超出正文那一栏。
 *   6. 题注：没写就什么都不显示；选中物体（或者光标在它里面）时下面出现“添加题注”，点一下就能写。
 *      题注是普通的文字：能设格式，能检索到，算字数。在题注里按回车，就到物体下面接着写正文。
 *   7. 键盘：方向键碰到物体先选中它；选中时再往下（往右）按一下是进去（表格进第一格，聊天记录进名字，图片进题注），
 *      往上（往左）是出来；从物体里往回走到头，又是选中它。选中物体时按回车，在它下面另起一段。
 */

import { Node } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { GapCursor } from '@tiptap/pm/gapcursor';
import { Fragment, type Node as PMNode, type ResolvedPos, type Slice } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView, type NodeView, type ViewMutationRecord } from '@tiptap/pm/view';
import { t } from '../../../shared/i18n';
import { DEFAULT_ALIGN, isAlign, type Align } from '../../../shared/text';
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

/** 对齐按钮现在管的是哪个物体：选中了它，或者光标在它里面。表格的格子里是一段段文字，各有各的对齐，不算；都不是就是 null。 */
export function alignedFigure(selection: Selection): FigureRef | null {
  const { $from } = selection;
  return $from.depth > 1 && $from.node(2).type.name === 'table' ? null : figureAt(selection);
}

/** 选区碰到了物体：在它里面、选中了它，或者跨过了它。 */
export function touchesFigure({ $from, to }: Selection): boolean {
  let found = false;
  $from.doc.nodesBetween($from.pos, to, (node) => {
    found ||= node.type.name === 'figure';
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
 * 把一个或几个物体放进正文，返回要执行的那一步（独立成一步撤销由调用方负责），以及物体放在了哪儿（第一个物体的位置）。
 * at：放在哪儿，省略就是选区所在的地方。
 *   - 在一段话中间：从这里把这段话分开（在列表里，列表也从这里断开），物体放在两半中间，光标在后半段开头——
 *     接着写的就是原来光标后面的那些字；
 *   - 在一段的开头：物体放在这一段前面，光标还在这一段开头；
 *   - 在一段的末尾、空行上：物体放在这一段后面，光标到物体下面的一个空行上（下面本来就是空行就用它，不然新起一行）；
 *   - 在一个物体里（题注、表格里），或者选中了一个物体：放在那个物体后面。
 */
export function insertFigures(state: EditorState, figures: readonly PMNode[], at?: number): { tr: Transaction; at: number } {
  const tr = state.tr;
  const { doc, selection } = state;
  const selected = at === undefined && selection instanceof NodeSelection ? figureAt(selection) : null;
  const $at = doc.resolve(at ?? selection.from);
  const host = selected ?? figureOf($at);

  let insertAt: number;
  /** 光标原来所在的那一段，光标后面还有没有字。 */
  let textAfter = false;
  if (host) insertAt = host.pos + host.node.nodeSize;
  else if ($at.depth === 0) insertAt = at ?? selection.from;
  else {
    textAfter = $at.parent.isTextblock && $at.parentOffset < $at.parent.content.size;
    const first = Selection.findFrom(doc.resolve($at.start(1)), 1, true);
    const last = Selection.findFrom(doc.resolve($at.end(1)), -1, true);
    if (first && first.from === $at.pos) insertAt = $at.before(1);
    else if (last && last.from === $at.pos) insertAt = $at.after(1);
    else {
      tr.split($at.pos, $at.depth);
      insertAt = $at.pos + $at.depth;
    }
  }
  tr.insert(insertAt, Fragment.from(figures));

  // 光标放到物体下面
  let after = insertAt;
  for (const f of figures) after += f.nodeSize;
  const next = tr.doc.resolve(after).nodeAfter;
  if (textAfter || (next?.type.name === 'paragraph' && next.content.size === 0)) {
    tr.setSelection(Selection.findFrom(tr.doc.resolve(after), 1, true) ?? Selection.near(tr.doc.resolve(after)));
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
 * 复制的只是一个物体里的一部分（一格里的几个字、几句话、题注里的一截）。这样的内容在剪贴板上也套着外面的 figure，
 * 只是不齐全：主体和题注少了一样。
 */
export function isPartOfFigure({ content }: Slice): boolean {
  return content.childCount === 1 && content.firstChild!.type.name === 'figure' && content.firstChild!.childCount === 1;
}

/** 粘贴的内容里有物体（只是一个物体里的一部分不算）。 */
export function hasFigure(slice: Slice): boolean {
  return !isPartOfFigure(slice) && slice.content.content.some((node) => node.type.name === 'figure');
}

/**
 * 光标在一个物体里（题注、格子、一句话里），粘贴的内容里又有物体：物体里放不下物体，都放到它后面。不是这种情况：null。
 * 不这样的话，编辑器会把光标所在的物体从光标处拆成两个。
 */
export function pasteAfterFigure(state: EditorState, slice: Slice): Transaction | null {
  const tr = state.tr.deleteSelection();
  const host = figureOf(tr.selection.$from);
  if (!host || !hasFigure(slice)) return null;
  const at = host.pos + host.node.nodeSize;
  const before = tr.steps.length;
  tr.replace(at, at, slice);
  // 光标到粘贴的内容末尾；最后是一个物体的，到它下面
  const end = tr.doc.resolve(tr.mapping.slice(before).map(at));
  return tr.setSelection(Selection.near(end, slice.content.lastChild!.type.name === 'figure' ? 1 : -1)).scrollIntoView();
}

/** 行内的叶子节点（引用、硬换行）在纯文字里写成什么：用它自己的 renderText（TipTap 把它放在节点规格的 toText 上）。 */
function leafText(leaf: PMNode): string {
  const toText = (leaf.type.spec as { toText?: (props: { node: PMNode }) => string }).toText;
  return toText ? toText({ node: leaf }) : '';
}

/**
 * 一个物体复制到别的软件里是什么样的纯文字：表格一行一行，格子之间用制表符隔开（贴进电子表格就是一格一格的）；
 * 聊天记录一句一行，前面写着是谁说的（“小林：到了吗”“我：到了”）；题注单独一行；图片本身没有文字。
 * 只复制了物体里的一部分（几个格子里的几个字、一句话里的几个字）时，就是那一部分的字；复制了几句话，每一句前面也写着是谁说的。
 */
function figureText(node: PMNode, from: number, to: number): string {
  const part = node.cut(from, to);
  const body = part.firstChild!;
  const isChat = body.type.name === 'chat';
  if (part !== node && !(isChat && body.childCount > 1)) return node.textBetween(from, to, '\n', leafText);
  const textOf = (n: PMNode): string => n.textBetween(0, n.content.size, ' ', leafText);
  const lines: string[] = [];
  if (body.type.name === 'table') body.forEach((row) => lines.push(row.children.map(textOf).join('\t')));
  if (isChat) {
    const { me, them } = t().chat;
    const name = textOf(node.firstChild!.firstChild!) || them;
    body.forEach((line) => {
      if (line.type.name === 'chatMessage' && line.content.size) lines.push(t().common.colon(line.attrs.side === 'me' ? me : name, textOf(line)));
    });
  }
  const caption = part.lastChild!;
  if (caption.type.name === 'caption' && caption.content.size) lines.push(textOf(caption));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

/** 文档：最外层是一段段文字（段落、列表），以及物体。 */
export const Doc = Node.create({
  name: 'doc',
  topNode: true,
  content: '(block | figure)+',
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
// 插件：哪个物体正“在用”、正在放进来的图片、点图片选中物体、往物体里粘贴物体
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

/** 鼠标落在哪个图片上：图片所在物体的位置；没落在图片上是 null。 */
function imageFigureAt(view: EditorView, event: MouseEvent): number | null {
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!hit || hit.inside < 0 || view.state.doc.nodeAt(hit.inside)?.type.name !== 'image') return null;
  return figureOf(view.state.doc.resolve(hit.inside))?.pos ?? null;
}

function figurePlugin(): Plugin<DecorationSet> {
  const selectFigure = (view: EditorView, pos: number): void => {
    const sel = view.state.selection;
    if (!(sel instanceof NodeSelection && sel.from === pos)) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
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
        // 在图片上按下鼠标：马上选中整个物体，这样按住就能拖走它（拖的总是整个物体，连同题注）。
        mousedown(view, event) {
          if (event.button !== 0 || onFigureControl(event)) return false;
          const pos = imageFigureAt(view, event);
          if (pos !== null) selectFigure(view, pos);
          return false;
        },
      },
      // 点（双击、三击）图片：选中整个物体，而不是把光标放到旁边的题注里。
      handleClickOn(view, _pos, node, nodePos, _event, direct) {
        if (!direct || node.type.name !== 'image') return false;
        const fig = figureOf(view.state.doc.resolve(nodePos));
        if (fig) selectFigure(view, fig.pos);
        return true;
      },
      handleDoubleClickOn: (_view, _pos, node, _nodePos, _event, direct) => direct && node.type.name === 'image',
      handleTripleClickOn: (_view, _pos, node, _nodePos, _event, direct) => direct && node.type.name === 'image',
      handlePaste(view, _event, slice) {
        const tr = pasteAfterFigure(view.state, slice);
        if (tr) view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste'));
        return tr !== null;
      },
    },
  });
}
