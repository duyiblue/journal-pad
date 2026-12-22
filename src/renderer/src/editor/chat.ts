/**
 * 聊天记录：物体的一种主体（物体共同的规则见 figure.ts）。两个人的对话，像微信聊天的截图，只是样子统一、要多长有多长。
 *
 *   chat
 *   ├─ chatName：对方的名字，在最上面
 *   └─ chatMessage（side：them 对方说的，靠左；me 我说的，靠右）：一句一个，至少有一句
 *
 * 名字和每一句都是普通的文字：能设格式，能检索到，算字数。里面放不下图片、表格、列表。
 *
 * 写起来像在聊天软件里打字：
 *   - 回车是“发出去”（chatEnter）：写完名字到第一句，写完一句到下一句——下一句本来空着就写它，不然在下面加一句，
 *     还是同一个人说的；光标在一句中间，就从那里分成两句。空着的最后一句上按回车，是说完了：去掉它，到物体下面接着写正文。
 *     ⇧回车在一句里面换行（TipTap 自带的硬换行）。
 *   - Tab 把这一句换成另一个人说的；在名字里是到第一句。
 *   - 退格、删除键按在一句的头尾（deleteAtEdge）：空着的那句去掉；两句是同一个人说的就并成一句；不是同一个人说的，
 *     什么都不做——不把一个人的话并进另一个人嘴里，也不并进名字里。
 * 插入、删除、换人说也在工具栏的聊天记录菜单和右键菜单里（chatTransaction）。
 */

import { commands as builtin, Node } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode, type ResolvedPos, type Schema } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView, type NodeView, type ViewMutationRecord } from '@tiptap/pm/view';
import { t } from '../../../shared/i18n';
import type { ChatOp, ChatSide } from '../../../shared/types';
import {
  addGrip,
  addResizeHandles,
  deleteFigure,
  figureOf,
  figurePosOf,
  hasFigure,
  isPartOfFigure,
  onFigureControl,
  paragraphAfter,
} from './figure';

/** 最窄能拖到多宽（像素，100% 缩放下）：再窄气泡里就放不下几个字了。 */
const MIN_WIDTH = 160;

/** 没有另外选的时候，新的聊天记录是一来一回两句。 */
export const NEW_CHAT: readonly ChatSide[] = ['them', 'me'];

export function otherSide(side: unknown): ChatSide {
  return side === 'me' ? 'them' : 'me';
}

/** 一段空的聊天记录，放在一个物体里；sides：一句一句各是谁说的。 */
export function chatFigure(schema: Schema, sides: readonly ChatSide[]): PMNode {
  return figureWith(schema, [schema.nodes.chatName!.create(), ...sides.map((side) => schema.nodes.chatMessage!.create({ side }))]);
}

function figureWith({ nodes }: Schema, lines: readonly PMNode[]): PMNode {
  return nodes.figure!.create(null, [nodes.chat!.create(null, lines), nodes.caption!.create()]);
}

// ---------------------------------------------------------------------------
// 选区在聊天记录里的什么地方
// ---------------------------------------------------------------------------

interface ChatSpot {
  chat: PMNode;
  /** 聊天记录在文档里的位置。 */
  pos: number;
  /** 选区的头、尾各在第几句里（从 0 数起）；在名字里是 -1。 */
  first: number;
  last: number;
}

/** 选区的头尾都在同一段聊天记录里才算；不在是 null。 */
function chatSpot({ $from, $to }: Selection): ChatSpot | null {
  if ($from.depth < 3 || $from.node(2).type.name !== 'chat' || $to.depth < 3 || $to.start(2) !== $from.start(2)) return null;
  return { chat: $from.node(2), pos: $from.before(2), first: $from.index(2) - 1, last: $to.index(2) - 1 };
}

/** 第 index 句前面的位置（index 等于句数时，是最后一句后面）。 */
function messagePos({ chat, pos }: ChatSpot, index: number): number {
  let at = pos + 1;
  for (let i = 0; i <= index; i++) at += chat.child(i).nodeSize;
  return at;
}

/** 第 index 句；没有这一句（超出头尾）是 null。 */
function messageAt({ chat }: ChatSpot, index: number): PMNode | null {
  return index < 0 ? null : chat.maybeChild(index + 1);
}

// ---------------------------------------------------------------------------
// 菜单上的操作
// ---------------------------------------------------------------------------

/** 光标在聊天记录里时，菜单上哪几项能用。 */
export interface ChatState {
  /** 光标在一句话里（不是在名字里）：能在它上面插入、能换人说。 */
  message: boolean;
  /** 能删掉选中的这一句（几句）：至少要留一句。 */
  deletable: boolean;
}

export function chatState(state: EditorState): ChatState | null {
  const spot = chatSpot(state.selection);
  if (!spot) return null;
  const picked = spot.last - Math.max(spot.first, 0) + 1;
  return { message: picked > 0, deletable: picked > 0 && picked < spot.chat.childCount - 1 };
}

/** 对光标所在的聊天记录做一种操作（选中了几句，就是对这几句）：返回要执行的那一步；做不了是 null。 */
export function chatTransaction(state: EditorState, op: ChatOp): Transaction | null {
  const spot = chatSpot(state.selection);
  if (!spot) return null;
  if (op === 'deleteChat') return deleteFigure(state);
  const { message, deletable } = chatState(state)!;
  const first = Math.max(spot.first, 0);
  const { last } = spot;
  const tr = state.tr;
  if (op === 'switchSide') {
    if (!message) return null;
    for (let i = first; i <= last; i++) tr.setNodeAttribute(messagePos(spot, i), 'side', otherSide(messageAt(spot, i)!.attrs.side));
    if (state.storedMarks) tr.ensureMarks(state.storedMarks);
  } else if (op === 'deleteMessage') {
    if (!deletable) return null;
    const at = messagePos(spot, first);
    tr.delete(at, messagePos(spot, last + 1));
    // 光标到顶替上来的那一句；删的是最后几句，就到剩下的最后一句
    tr.setSelection(Selection.findFrom(tr.doc.resolve(at), messageAt(spot, last + 1) ? 1 : -1, true)!);
  } else {
    const above = op === 'themAbove' || op === 'meAbove';
    if (above && !message) return null;
    const at = messagePos(spot, above ? first : last + 1);
    tr.insert(at, state.schema.nodes.chatMessage!.create({ side: op === 'meAbove' || op === 'meBelow' ? 'me' : 'them' }));
    tr.setSelection(TextSelection.create(tr.doc, at + 1));
  }
  return tr.scrollIntoView();
}

// ---------------------------------------------------------------------------
// 键盘
// ---------------------------------------------------------------------------

/** 按回车（规则见文件开头）。光标不在聊天记录里，不归这里管：null。 */
export function chatEnter(state: EditorState): Transaction | null {
  const spot = chatSpot(state.selection);
  if (!spot) return null;
  const { $from, empty } = state.selection;
  const { first } = spot;
  const tr = state.tr;
  const goTo = (index: number): Transaction => tr.setSelection(TextSelection.create(tr.doc, messagePos(spot, index) + 1)).scrollIntoView();
  if (first < 0) return goTo(0);

  const blank = $from.parent.content.size === 0;
  const next = messageAt(spot, first + 1);
  if (empty && blank) {
    if (next) return goTo(first + 1);
    // 说完了。至少要有一句：只有这一句的话，空着也留下
    const out = leave(state);
    return messageAt(spot, 1) ? out.delete($from.before(), $from.after()) : out;
  }
  // 正在用的格式（加粗、字号……）带到下一句，和正文里另起一段一样
  const marks = state.storedMarks ?? ($from.parentOffset > 0 ? $from.marks() : null);
  if (empty && $from.parentOffset === $from.parent.content.size && next?.content.size === 0) goTo(first + 1);
  else {
    // 选中了好几句里的字：删掉它们，剩下的后半截还是原来那个人说的
    const { type, attrs } = messageAt(spot, spot.last)!;
    tr.deleteSelection();
    tr.split(tr.selection.from, 1, [{ type, attrs }]);
  }
  if (marks) tr.ensureMarks(marks);
  return tr.scrollIntoView();
}

/** 到物体下面接着写：下面本来就是空行就用它，不然另起一段。 */
function leave(state: EditorState): Transaction {
  const fig = figureOf(state.selection.$from)!;
  const after = fig.pos + fig.node.nodeSize;
  const below = state.doc.nodeAt(after);
  if (below?.type.name !== 'paragraph' || below.content.size > 0) return paragraphAfter(state, fig);
  return state.tr.setSelection(TextSelection.create(state.doc, after + 1)).scrollIntoView();
}

/**
 * 退格（dir 是 -1）、删除键（dir 是 1）按在名字、一句话的头（尾）上时该做的事（规则见文件开头），直接做在 tr 上；可能什么都不做。
 * 返回 false：不归这里管（光标不在头尾，或者不在聊天记录里）。
 */
function deleteAtEdge(tr: Transaction, dir: -1 | 1, dispatch: boolean): boolean {
  const spot = chatSpot(tr.selection);
  const { $from, empty } = tr.selection;
  const here = $from.parent;
  if (!spot || !empty || $from.parentOffset !== (dir < 0 ? 0 : here.content.size)) return false;
  const { first } = spot;
  if (!dispatch || first < 0) return true;
  const beside = messageAt(spot, first + dir);
  if (here.content.size === 0 && (beside || (dir < 0 && messageAt(spot, 1)))) {
    const at = $from.before();
    tr.delete(at, $from.after());
    tr.setSelection(Selection.findFrom(tr.doc.resolve(at), dir, true)!);
  } else if (beside?.content.size === 0) {
    const at = messagePos(spot, first + dir);
    tr.delete(at, at + beside.nodeSize);
  } else if (beside?.attrs.side === here.attrs.side) {
    tr.join(dir < 0 ? $from.before() : $from.after());
  }
  return true;
}

// ---------------------------------------------------------------------------
// 粘贴
// ---------------------------------------------------------------------------

/** 复制的是一段聊天记录里的几句（剪贴板上还套着外面的 figure、chat）：就是这几句。别的内容，包括只有一句里的几个字，是 null。 */
function copiedLines(slice: Slice): readonly PMNode[] | null {
  const chat = isPartOfFigure(slice) ? slice.content.firstChild!.firstChild! : null;
  return chat?.type.name === 'chat' && chat.childCount > 1 ? chat.children : null;
}

/**
 * 粘贴、拖放的内容，换成放的地方（$pos）装得下的样子：
 *   - 从聊天记录里复制的几句，粘贴到聊天记录外面，是一段新的聊天记录；粘贴到一句话里，还是一句一句的，各是谁说的不变
 *     （见 pasteMessages；连名字一起复制的，名字不带进来，它不是一句话）；
 *   - 别的文字（包括从一句里复制的几个字），粘贴到一句话里，不管几段都写进这一句，段与段之间换行；粘贴到名字里，连成一行。
 * 内容里有物体的，在聊天记录里不动它：整个放到聊天记录后面（见 figure.ts 的 handlePaste）。
 */
export function fitPasted(slice: Slice, $pos: ResolvedPos): Slice {
  const { schema } = $pos.doc.type;
  const { chatName, chatMessage, hardBreak } = schema.nodes;
  const target = $pos.parent.type;
  const lines = copiedLines(slice);
  if (target !== chatName && target !== chatMessage) {
    if (!lines) return slice;
    return new Slice(Fragment.from(figureWith(schema, lines[0]!.type === chatName ? lines : [chatName!.create(), ...lines])), 0, 0);
  }
  if (target === chatMessage && lines) return new Slice(Fragment.from(lines.filter((line) => line.type === chatMessage)), 0, 0);
  if (hasFigure(slice)) return slice;
  const inline: PMNode[] = [];
  const collect = (content: Fragment): void => {
    if (!content.firstChild?.isInline) return content.forEach((n) => collect(n.content));
    if (inline.length) inline.push(hardBreak!.create());
    inline.push(...content.content);
  };
  collect(slice.content);
  return new Slice(Fragment.from(target === chatName ? inline.map((n) => (n.type === hardBreak ? schema.text(' ') : n)) : inline), 0, 0);
}

/** 把复制的几句话粘贴进聊天记录：接在光标所在的那一句后面（那一句空着就顶替它），光标到最后一句的末尾。粘贴的不是几句话：null。 */
export function pasteMessages(state: EditorState, slice: Slice): Transaction | null {
  if (slice.content.firstChild?.type.name !== 'chatMessage') return null;
  const tr = state.tr.deleteSelection();
  const spot = chatSpot(tr.selection);
  if (!spot || spot.first < 0) return null;
  const at = messagePos(spot, messageAt(spot, spot.first)!.content.size ? spot.first + 1 : spot.first);
  tr.replaceWith(at, messagePos(spot, spot.first + 1), slice.content);
  return tr.setSelection(TextSelection.create(tr.doc, at + slice.content.size - 1)).scrollIntoView();
}

// ---------------------------------------------------------------------------
// 画在页面上
// ---------------------------------------------------------------------------

class ChatView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;
  private readonly stopResize: () => void;

  constructor(view: EditorView, getPos: () => number | undefined) {
    this.dom = document.createElement('div');
    this.dom.className = 'jp-chat';
    this.contentDOM = document.createElement('div');
    this.contentDOM.className = 'jp-chat-panel';
    this.dom.append(this.contentDOM);
    const figurePos = figurePosOf(view, getPos);
    addGrip(view, this.dom, figurePos, () => t().chat.select);
    this.stopResize = addResizeHandles(view, this.dom, figurePos, MIN_WIDTH);
  }

  stopEvent(event: Event): boolean {
    return onFigureControl(event);
  }

  ignoreMutation(m: ViewMutationRecord): boolean {
    return m.type !== 'selection' && !this.contentDOM.contains(m.target);
  }

  destroy(): void {
    this.stopResize();
  }
}

/** 空着的名字、空着的话里写着提示（“对方的名字”“对方说…”“我说…”）；只读的文章里不显示（见样式表）。 */
function hints(state: EditorState): DecorationSet | null {
  const out: Decoration[] = [];
  state.doc.forEach((fig, pos) => {
    const body = fig.type.name === 'figure' ? fig.firstChild! : null;
    if (body?.type.name !== 'chat') return;
    body.forEach((line, offset) => {
      if (line.content.size > 0) return;
      const { nameHint, says } = t().chat;
      const at = pos + 2 + offset;
      const hint = line.type.name === 'chatName' ? nameHint : says[line.attrs.side as ChatSide];
      out.push(Decoration.node(at, at + line.nodeSize, { 'data-placeholder': hint }));
    });
  });
  return out.length ? DecorationSet.create(state.doc, out) : null;
}

function chatPlugin(): Plugin {
  return new Plugin({
    key: new PluginKey('jpChat'),
    props: {
      decorations: hints,
      handlePaste(view, _event, slice) {
        const tr = pasteMessages(view.state, slice);
        if (tr) view.dispatch(tr.setMeta('paste', true).setMeta('uiEvent', 'paste'));
        return tr !== null;
      },
    },
  });
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

export const Chat = Node.create({
  name: 'chat',
  group: 'figureBody',
  content: 'chatName chatMessage+',
  isolating: true,
  selectable: false, // 能整个选中的是外面的物体（下面两个节点也一样）
  allowGapCursor: false,

  // 只认这个软件自己复制出去的聊天记录。
  parseHTML: () => [{ tag: 'div[data-jp-chat]' }],
  renderHTML: () => ['div', { 'data-jp-chat': '' }, 0],

  addNodeView() {
    return ({ view, getPos }) => new ChatView(view, getPos);
  },

  addKeyboardShortcuts() {
    /** 光标在聊天记录里：做这一步；不在：这个键不归这里管。 */
    const key = (step: (state: EditorState) => Transaction | null) => (): boolean => {
      const tr = step(this.editor.state);
      if (tr) this.editor.view.dispatch(tr);
      return tr !== null;
    };
    const tab = key((state) => (chatState(state)?.message ? chatTransaction(state, 'switchSide') : chatEnter(state)));
    return { Enter: key(chatEnter), Tab: tab, 'Shift-Tab': tab };
  },

  // 退格、删除键有好几种按法（⌥⌫、⌘⌫、⌃D……），按在一段的头（尾）时，TipTap 先走到的都是这两个命令。
  // 这个扩展排在 TipTap 自带的后面，同名的命令以这里的为准。
  addCommands() {
    return {
      joinBackward: () => (props) => deleteAtEdge(props.tr, -1, !!props.dispatch) || builtin.joinBackward()(props),
      deleteCurrentNode: () => (props) => deleteAtEdge(props.tr, 1, !!props.dispatch) || builtin.deleteCurrentNode()(props),
    };
  },

  addProseMirrorPlugins() {
    return [chatPlugin()];
  },
});

export const ChatName = Node.create({
  name: 'chatName',
  content: 'inline*',
  isolating: true,
  selectable: false,
  parseHTML: () => [{ tag: 'div[data-jp-chat-name]' }],
  renderHTML: () => ['div', { 'data-jp-chat-name': '' }, 0],
});

export const ChatMessage = Node.create({
  name: 'chatMessage',
  content: 'inline*',
  selectable: false,
  addAttributes() {
    return {
      side: {
        default: 'them',
        validate: (value: unknown) => {
          if (value !== 'them' && value !== 'me') throw new RangeError('chat side');
        },
        parseHTML: (el: HTMLElement) => (el.dataset.side === 'me' ? 'me' : 'them'),
        renderHTML: (attrs: Record<string, unknown>) => ({ 'data-side': attrs.side }),
      },
    };
  },
  parseHTML: () => [{ tag: 'div[data-jp-chat-message]' }],
  // 外面一层占满一整行，气泡在里面（为什么见样式表）
  renderHTML: ({ HTMLAttributes }) => ['div', { 'data-jp-chat-message': '', ...HTMLAttributes }, ['div', { class: 'jp-bubble' }, 0]],
});
