/**
 * 聊天记录：物体的一种主体（物体共同的规则见 figure.ts）。两个人的对话，像微信聊天的截图，只是样子统一、要多长有多长。
 *
 *   chat
 *   ├─ chatName：对方的名字，在最上面
 *   └─ chatMessage（side：them 对方说的，靠左；me 我说的，靠右；time：什么时候说的，可以没有）：一句一个，至少有一句
 *
 * 名字和每一句都是普通的文字：能设格式，能检索到，算字数。里面放不下图片、表格、列表。
 * 标着的日期和时间居中写在那一句上面，和微信一样。它和“是谁说的”一样是这一句的属性，不是正文：不算字数，检索不到；
 * 这一句挪到哪儿，它跟到哪儿。
 *
 * 写起来像在聊天软件里打字：
 *   - 回车是“发出去”（chatEnter）：写完名字到第一句，写完一句到下一句——下一句本来空着就写它，不然在下面加一句，
 *     还是同一个人说的；光标在一句中间，就从那里分成两句。空着的最后一句上按回车，是说完了：去掉它，到物体下面接着写正文。
 *     ⇧回车在一句里面换行（TipTap 自带的硬换行）。
 *   - Tab 把这一句换成另一个人说的；在名字里是到第一句。
 *   - 退格、删除键按在一句的头尾（deleteAtEdge）：先碰到标着的日期和时间，就去掉它；空着的那句去掉；两句是同一个人说的就并成一句；
 *     不是同一个人说的，什么都不做——不把一个人的话并进另一个人嘴里，也不并进名字里。
 * 插入、删除、换人说也在工具栏的聊天记录菜单和右键菜单里（chatTransaction），标日期和时间也从那里开始（editTime），标着的点一下就能改。
 */

import { commands as builtin, Node } from '@tiptap/core';
import type { Node as PMNode, Schema, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView, type NodeView, type ViewMutationRecord } from '@tiptap/pm/view';
import { t } from '../../../shared/i18n';
import { formatStamp, inputValueToStamp, isValidStamp, stampDay } from '../../../shared/time';
import type { ChatOp, ChatSide } from '../../../shared/types';
import { addDatePicker } from '../datePicker';
import { imeKey } from '../ime';
import { addGrip, addResizeHandles, deleteFigure, dispatchPaste, figureOf, figurePosOf, onFigureControl, paragraphAfter } from './figure';

/** 最窄能拖到多宽（像素，100% 缩放下）：再窄气泡里就放不下几个字了。 */
const MIN_WIDTH = 160;

/** 没有另外选的时候，新的聊天记录是一来一回两句。 */
export const NEW_CHAT: readonly ChatSide[] = ['them', 'me'];

export function otherSide(side: unknown): ChatSide {
  return side === 'me' ? 'them' : 'me';
}

/** 一句话：谁说的，写着什么（省略就是空着），什么时候说的。 */
export interface ChatLine {
  side: ChatSide;
  text?: string;
  time?: string | null;
}

/** 一段聊天记录，放在一个物体里。name：对方的名字。 */
export function chatFigure(schema: Schema, lines: readonly ChatLine[], name = ''): PMNode {
  const { figure, chat, chatName, chatMessage, caption, hardBreak } = schema.nodes;
  const inline = (text: string): PMNode[] =>
    text.split('\n').flatMap((part, i) => [...(i ? [hardBreak!.create()] : []), ...(part ? [schema.text(part)] : [])]);
  const messages = lines.map(({ side, text = '', time = null }) => chatMessage!.create({ side, time }, inline(text)));
  return figure!.create(null, [chat!.create(null, [chatName!.create(null, inline(name)), ...messages]), caption!.create()]);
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
  /** 光标在一句话里（不是在名字里）：能在它上面插入、能换人说、能标日期和时间。 */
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
export function chatTransaction(state: EditorState, op: Exclude<ChatOp, 'editTime'>): Transaction | null {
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
    const { type, attrs } = messageAt(spot, spot.last)!;
    tr.deleteSelection();
    const { $from: $at } = tr.selection;
    // 在一句的开头：上面多出来空的一句，标着的时间还跟着原来的字
    if (first === spot.last && $at.parentOffset === 0) tr.insert($at.before(), type.create({ side: attrs.side }));
    // 分成两句，时间留在前半截上面；选中了好几句里的字，剩下的后半截还是原来那一句的，谁说的、什么时候说的都不变
    else tr.split($at.pos, 1, [{ type, attrs: first < spot.last ? attrs : { ...attrs, time: null } }]);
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
  // 光标往这边走，先碰到的是标着的时间：往前是这一句的，往后是下一句的（这一句空着，去掉的就是它自己）
  const timed = dir < 0 ? first : first + 1;
  if (messageAt(spot, timed)?.attrs.time && (dir < 0 || here.content.size > 0)) {
    tr.setNodeAttribute(messagePos(spot, timed), 'time', null);
  } else if (here.content.size === 0 && (beside || (dir < 0 && messageAt(spot, 1)))) {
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
// 标在一句话上面的日期和时间
// ---------------------------------------------------------------------------

/** 正开着输入框，在改哪一句的日期和时间。 */
interface TimeEdit {
  /** 每打开一次换一个号码。 */
  id: number;
  /** 这一句在文档里的位置。 */
  at: number;
  /** 还没有标过的，日期先填上这一天。 */
  day: string;
}

const chatKey = new PluginKey<TimeEdit | null>('jpChat');
let opened = 0;

const editing = (state: EditorState): TimeEdit | null => chatKey.getState(state) ?? null;

/** 在 at 处的那一句上面打开输入框。光标也放在这一句里，改完就接着写它；选着字的收成光标，不然接着打的字会把选中的换掉。 */
function openTime(tr: Transaction, at: number, day: string): Transaction {
  const end = at + tr.doc.nodeAt(at)!.nodeSize - 1;
  const { empty, from } = tr.selection;
  if (!empty || from < at || from > end) tr.setSelection(TextSelection.create(tr.doc, end));
  return tr.setMeta(chatKey, { id: ++opened, at, day } satisfies TimeEdit);
}

/**
 * 给光标所在的那一句（选中了几句，是头一句）标上日期和时间，或者改原来标着的：在它上面打开输入框（timeBox）。
 * 还没有标过的，日期先填上：前面最近标过的那一句是哪天，就是哪天；都没有标过，就是 day。
 */
export function editTime(state: EditorState, day: string): Transaction | null {
  const spot = chatSpot(state.selection);
  if (!spot || spot.last < 0) return null;
  const first = Math.max(spot.first, 0);
  const before = spot.chat.children.slice(1, first + 1).findLast((line) => line.attrs.time);
  return openTime(state.tr, messagePos(spot, first), before ? stampDay(before.attrs.time) : day);
}

/** 收起一份编辑状态里正开着的输入框。文章被切走、状态暂存起来之前调用：下次打开不该还开着。 */
export function stripTimeEdit(state: EditorState): EditorState {
  return editing(state) ? state.apply(state.tr.setMeta(chatKey, null)) : state;
}

/** 正在改的那一句标成 time（null：不标）。一次打开里不管改几下，合起来是一步撤销。没有变化是 null。 */
export function setTime(state: EditorState, time: string | null): Transaction | null {
  const edit = editing(state);
  if (!edit || state.doc.nodeAt(edit.at)!.attrs.time === time) return null;
  // 撤销历史把带着同一个记号的几步并成一步（这个记号本来是给输入法组字用的）
  const tr = state.tr.setNodeAttribute(edit.at, 'time', time).setMeta('composition', `time-${edit.id}`);
  return state.storedMarks ? tr.ensureMarks(state.storedMarks) : tr;
}

/** 标着的日期和时间：点一下，换成输入框。 */
function timeLabel(view: EditorView, getPos: () => number | undefined, text: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'jp-chat-time';
  const label = document.createElement('span');
  label.textContent = text;
  label.addEventListener('mouseenter', () => (label.title = view.editable ? t().chat.timeTip : ''));
  label.addEventListener('mousedown', (event) => {
    const at = getPos();
    if (event.button !== 0 || event.ctrlKey || at === undefined || !view.editable) return; // 按着 ⌃ 点是右键菜单
    event.preventDefault();
    view.dispatch(openTime(view.state.tr, at, ''));
  });
  row.append(label);
  return row;
}

/**
 * 改日期和时间的输入框，就在那一句上面。没有“确定”：两个框都填全了就标着，没有填全就是不标，改到哪儿算哪儿，
 * 和正文一样随时交给主进程。按回车、Esc，或者去了别处，就是改完了。
 */
function timeBox(view: EditorView, { id, day }: TimeEdit, time: string | null): HTMLElement {
  const row = document.createElement('div');
  row.className = 'jp-chat-time';
  const field = (type: 'date' | 'time', value: string): HTMLInputElement => {
    const input = document.createElement('input');
    input.type = type;
    input.value = value;
    input.required = true; // 日历上不用“清除”：不标了，点后面的叉
    input.dataset.testid = `chat-${type}`;
    const box = document.createElement('div');
    box.className = 'date-field';
    box.append(input);
    row.append(box);
    addDatePicker(input);
    return input;
  };
  const date = field('date', time ? stampDay(time) : day);
  date.max = '9999-12-31';
  const clock = field('time', time ? time.slice(11, 16) : '');
  const remove = document.createElement('button');
  remove.textContent = '×';
  remove.title = t().chat.removeTime;
  remove.dataset.testid = 'chat-time-remove';
  row.append(remove);

  const set = (next: string | null): void => {
    const tr = view.editable ? setTime(view.state, next) : null;
    if (tr) view.dispatch(tr);
  };
  const close = (): void => {
    if (editing(view.state)?.id === id) view.dispatch(view.state.tr.setMeta(chatKey, null));
  };
  const done = (): void => {
    close();
    view.focus();
  };
  row.addEventListener('input', () => set(inputValueToStamp(`${date.value}T${clock.value}`)));
  remove.addEventListener('click', () => {
    set(null);
    done();
  });
  row.addEventListener('keydown', (event) => {
    const { key, target, shiftKey } = event;
    // 停在叉上时，回车是按它；再按 Tab 就走出去了，回到正文
    const over = key === 'Escape' || (target === remove ? key === 'Tab' && !shiftKey : key === 'Enter');
    if (!over || imeKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Enter' && target === date && !clock.value) clock.focus(); // 日期写好了，时间还空着：接着写时间
    else done();
  });
  row.addEventListener('focusout', (event) => {
    // 还在这几个框里，或者只是切到了别的软件（去看一眼是几点说的）：接着改
    if (row.contains(event.relatedTarget as Element | null) || row.contains(document.activeElement)) return;
    // 点了别处，等鼠标松开再收起：没有标上的，一收起来下面的东西就往上移，按着的时候移，那一下会点空，或者选中一截字
    if (document.querySelector(':active')) window.addEventListener('pointerup', () => setTimeout(close), { once: true, capture: true });
    else close();
  });
  return row;
}

// ---------------------------------------------------------------------------
// 粘贴
// ---------------------------------------------------------------------------

/**
 * 把复制的几句话粘贴进聊天记录：接在光标所在的那一句后面（那一句空着就顶替它），光标到最后一句的末尾。粘贴的不是几句话：null。
 * 别的内容粘贴进来是什么样子，见 figure.ts 的 fitPasted。
 */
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

/**
 * 一句话上面标着的日期和时间（正在改的，是输入框）夹在两句之间，光标放不进去。
 * 空着的名字、空着的话里写着提示（“对方的名字”“对方说…”“我说…”）；只读的文章里不显示（见样式表）。
 */
function decorate(state: EditorState): DecorationSet | null {
  const edit = editing(state);
  const out: Decoration[] = [];
  const above = (at: number, key: string, toDOM: (view: EditorView, getPos: () => number | undefined) => HTMLElement): void => {
    out.push(Decoration.widget(at, toDOM, { key, side: -1, ignoreSelection: true, stopEvent: (event) => event.type !== 'contextmenu' }));
  };
  state.doc.forEach((fig, pos) => {
    const body = fig.type.name === 'figure' ? fig.firstChild! : null;
    if (body?.type.name !== 'chat') return;
    body.forEach((line, offset) => {
      const at = pos + 2 + offset;
      const { time } = line.attrs;
      if (edit?.at === at) above(at, `edit-${edit.id}`, (view) => timeBox(view, edit, time));
      else if (time) {
        const label = formatStamp(time, false);
        above(at, label, (view, getPos) => timeLabel(view, getPos, label));
      }
      if (line.content.size > 0) return;
      const { nameHint, says } = t().chat;
      const hint = line.type.name === 'chatName' ? nameHint : says[line.attrs.side as ChatSide];
      out.push(Decoration.node(at, at + line.nodeSize, { 'data-placeholder': hint }));
    });
  });
  return out.length ? DecorationSet.create(state.doc, out) : null;
}

function chatPlugin(): Plugin<TimeEdit | null> {
  return new Plugin<TimeEdit | null>({
    key: chatKey,
    state: {
      init: () => null,
      apply(tr, edit) {
        const change = tr.getMeta(chatKey) as TimeEdit | null | undefined;
        if (change !== undefined || !edit) return change ?? null;
        const { pos, deleted } = tr.mapping.mapResult(edit.at);
        return deleted ? null : { ...edit, at: pos };
      },
    },
    // 输入框一打开就能打字。先写时间：日期多半已经是对的
    view: () => ({
      update(view, prev) {
        const edit = editing(view.state);
        if (edit && edit.id !== editing(prev)?.id) view.dom.querySelector<HTMLInputElement>('.jp-chat-time [type="time"]')?.focus();
      },
    }),
    props: {
      decorations: decorate,
      handlePaste: (view, _event, slice) => dispatchPaste(view, pasteMessages(view.state, slice)),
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
      // 不带时区的墙上时间，和文章的固有时间一样（见 shared/time.ts）；null 是没有标
      time: {
        default: null,
        validate: (value: unknown) => {
          if (value !== null && !isValidStamp(value)) throw new RangeError('chat time');
        },
        parseHTML: (el: HTMLElement) => (isValidStamp(el.dataset.time) ? el.dataset.time : null),
        renderHTML: (attrs: Record<string, unknown>) => (attrs.time ? { 'data-time': attrs.time } : {}),
      },
    };
  },
  parseHTML: () => [{ tag: 'div[data-jp-chat-message]' }],
  // 外面一层占满一整行，气泡在里面（为什么见样式表）
  renderHTML: ({ HTMLAttributes }) => ['div', { 'data-jp-chat-message': '', ...HTMLAttributes }, ['div', { class: 'jp-bubble' }, 0]],
});
