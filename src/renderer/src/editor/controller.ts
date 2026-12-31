/**
 * EditorController：整个窗口只有一个编辑器实例，这里负责
 *   - 在文章之间切换（每篇文章各自保留光标位置和完整的撤销历史）；
 *   - 把编辑内容及时同步给主进程（主进程那份才是“会被保存/会被恢复”的那份）；
 *   - 给工具栏、状态栏提供当前格式、字数等状态。
 *
 * 不变式：屏幕上看到的文档 == 主进程里这篇文章的内容（最多滞后一次同步的间隔）。
 */

import { Editor } from '@tiptap/core';
import { closeHistory, redoDepth, undoDepth, undoNoScroll } from '@tiptap/pm/history';
import type { Mark, Node as PMNode, Schema } from '@tiptap/pm/model';
import { EditorState, NodeSelection, Selection, TextSelection, type SelectionBookmark, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { type Mappable, Step, StepMap, StepResult } from '@tiptap/pm/transform';
import type { ContextMenuSpec } from '../../../shared/api';
import type { SearchOptions } from '../../../shared/search';
import {
  countText,
  DEFAULT_ALIGN,
  describeText,
  docToLines,
  EMPTY_DOC,
  isAlign,
  LEAF_PLACEHOLDER,
  type Align,
  type TextDetail,
} from '../../../shared/text';
import type { ArticleInput, ArticleMeta, Change, ChatOp, ChatSide, CiteShow, CiteStyle, DocJson, Note, TableOp } from '../../../shared/types';
import type { Range } from '../../../shared/search';
import { citeStyle } from '../../../shared/cite';
import { t } from '../../../shared/i18n';
import { stampDay } from '../../../shared/time';
import { api, errorCode, errorMessage, reportError } from '../api';
import { inNativeField } from '../fieldHistory';
import { chatFigure, chatState, chatTransaction, editTime, stripTimeEdit, type ChatLine, type ChatState } from './chat';
import {
  citationsAt,
  dropCarried,
  isBlankDoc,
  markPassage,
  refreshCitations,
  sourceOf,
  stripPassage,
  type CiteSource,
  type CiteTarget,
} from './citation';
import type { ColorMark, ColorName } from './color';
import { alignTargets, createExtensions, normalizePt, sanitizeFontFamily, setFont } from './extensions';
import {
  alignedFigure,
  dispatchStep,
  figureAt,
  figureOf,
  inCaption,
  insertFigures,
  isFigureAlign,
  markPending,
  pendingAt,
  pickedAt,
  stripPending,
  unmarkPending,
  type FigureAlign,
} from './figure';
import { clearFind, getFindState, replaceActive, replaceAll, selectActiveMatch, setFind, stepFind, stripFind } from './find';
import { relabelImages } from './image';
import { resetImages } from './images';
import { linkAround, linksTouched, unlink, wordsIn, writeLink, type LinkRef } from './link';
import { changeNotes, notesIn, placeNew, placeNotes, writtenNote, writtenNotes, type NoteGroup, type PlacedNote, type WritingNote } from './notes';
import { paintTransaction, pickFormat, type PaintFormat } from './painter';
import { locate, passageAt } from './passage';
import { turnInto, type PasteStyle } from './paste';
import { tableFigure, tableState, tableTransaction, type TableState } from './table';

export type { Align };
export type ToggleCommand = 'bold' | 'italic' | 'underline' | 'strike' | 'bulletList' | 'orderedList';
/** 格式刷怎么拿着：once 刷一次就放下；sticky 一直拿着，直到按 Esc 或者再点一次按钮。 */
export type PainterMode = 'once' | 'sticky';

/** 界面要画的一条批注。 */
export interface NoteView extends Pick<Note, 'id' | 'text' | 'createdAt' | 'editedAt'> {
  /** 文内查找找到的那些地方，和其中当前的那一处（没有是 -1）。 */
  found: Range[];
  foundActive: number;
}

/** 批的是同一段话的一组批注。 */
export interface NoteGroupView {
  key: string;
  kind: NoteGroup['kind'];
  inside: boolean;
  /** 批的是哪句。只在看不出来的时候有：同一段文字下面有好几组，或者正文里已经没有那段话了。 */
  quote: string | null;
  notes: NoteView[];
}

/** 屏幕上这篇文章的批注。内容不变时是同一个对象。 */
export interface NotesView {
  groups: readonly NoteGroupView[];
  /** 一共几条（还没写字的不算）。 */
  count: number;
  /** 正在写的那条。 */
  writing: string | null;
}

export interface EditorSnapshot {
  articleId: string | null;
  editable: boolean;
  /** 文章含有当前版本不认识的内容，为避免损坏已按只读打开。 */
  degraded: boolean;
  focused: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  bulletList: boolean;
  orderedList: boolean;
  align: Align | null;
  /** null = 默认字体；'mixed' = 选区内不一致。字号、字的颜色、底色也一样。 */
  fontFamily: string | null | 'mixed';
  fontSize: number | null | 'mixed';
  textColor: ColorName | null | 'mixed';
  highlight: ColorName | null | 'mixed';
  /** 格式刷是不是正拿在手里（以及怎么拿着）；没拿着是 null。 */
  painter: PainterMode | null;
  /** 刚粘贴完，还可以改成另一种样子：现在是哪一种。没有可改的是 null。每粘贴一次、改一次，都是另一个对象。 */
  paste: { readonly style: PasteStyle } | null;
  canUndo: boolean;
  canRedo: boolean;
  /** 这篇文章有修改没能交给主进程（同步失败）：内容目前只在这个窗口里。 */
  syncFailed: boolean;
  /** 所有有修改没能交给主进程的文章（不只是屏幕上这一篇）。内容不变时是同一个数组对象。 */
  unsynced: readonly string[];
  words: number;
  chars: number;
  /** 选区内的字数（没有选区时为 0）。 */
  selWords: number;
  selChars: number;
  /** 选区碰到的引用：一共几处，头一处引的是哪篇文章，显示成什么样（各处不一样时是 'mixed'）。没有碰到时是 null。 */
  cite: { count: number; target: string; show: CiteShow | 'mixed'; paren: boolean | 'mixed' } | null;
  /** “复制为引用”记下的那一处（引的是哪篇文章、其中哪段话）；还没有复制过是 null。 */
  heldCite: CiteSource | null;
  /**
   * 选区所在（或者选中的）物体：主体是哪一种（image、table、chat），怎么对齐，是不是整个选中了，光标是不是在它的题注里。
   * 不在物体里是 null。
   */
  figure: { kind: string; align: FigureAlign; selected: boolean; caption: boolean } | null;
  /** 光标在表格里、聊天记录里：那种菜单上哪几项能用。不在里面是 null。 */
  table: TableState | null;
  chat: ChatState | null;
  findQuery: string;
  findCount: number;
  findActive: number;
  notes: NotesView;
}

const SYNC_DELAY_MS = 350;
const SYNC_MAX_WAIT_MS = 1200;
const STASH_LIMIT = 120;

/**
 * 选中的段落是什么对齐方式（工具栏上亮哪个按钮）；各段不一样时为 null。
 * 按钮管的是物体时（见 alignedFigure），是这个物体的对齐方式。看的就是按钮会去改的那些段落、物体（见 alignTargets）。
 */
function selectionAlign(state: EditorState): Align | null {
  const sel = state.selection;
  const fig = alignedFigure(sel);
  if (fig) return isFigureAlign(fig.node.attrs.align) ? fig.node.attrs.align : 'center';
  const seen = new Set<Align>();
  for (const { node } of alignTargets(sel)) {
    const value: unknown = node.type.name === 'figure' ? node.attrs.align : node.attrs.textAlign;
    if (isAlign(value) && (node.type.name !== 'figure' || isFigureAlign(value))) seen.add(value);
  }
  return seen.size === 1 ? [...seen][0]! : null;
}

/** 选中的文字（选中了表格里的几个格子时，是这几格里的文字，一格接一格）。 */
function selectedText(doc: PMNode, selection: Selection): string {
  return selection.ranges.map((r) => plainText(doc, r.$from.pos, r.$to.pos)).join('\n');
}

/** 正文里 from 到 to 的纯文字，和主进程数字数用的是同一种（shared/text.ts 的 docToText）：一个文本块一行，硬换行也是换行。 */
function plainText(doc: PMNode, from: number, to: number): string {
  return doc.textBetween(from, to, '\n', (leaf) => (leaf.type.name === 'hardBreak' ? '\n' : LEAF_PLACEHOLDER));
}

/**
 * “标题从 prev 换成了 title”这件事，作为正文撤销历史里的一步。
 *
 * 标题不在文档里（它是标题框里的一行字），可“恢复历史版本”要把正文和标题一起换掉，撤销这一步时两样得一起回来。
 * 做法是让这次替换的事务多带一个这样的步骤：它不改文档，但撤销历史会像对待别的步骤一样记住它、
 * 在撤销 / 重做时把它的反向步骤放进事务里——我们看到事务里有它，就把标题换过去（见 followTitle）。
 * 这样“是哪一步”由撤销历史自己说了算，不用靠比对正文去猜；切到别的文章再回来（撤销历史跟着编辑状态一起暂存）也照样有效。
 */
class TitleStep extends Step {
  constructor(
    readonly title: string,
    readonly prev: string,
  ) {
    super();
  }
  apply(doc: PMNode): StepResult {
    return StepResult.ok(doc);
  }
  invert(): Step {
    return new TitleStep(this.prev, this.title);
  }
  map(_mapping: Mappable): Step {
    return this;
  }
  override getMap(): StepMap {
    return StepMap.empty;
  }
  /** 只存在于本机的撤销历史里，不参与序列化；万一被谁序列化了，也不把标题带出去。 */
  toJSON(): { stepType: string } {
    return { stepType: 'journalPadTitle' };
  }
}

interface StashEntry {
  state: EditorState;
  scrollTop: number;
}

/** 一篇文章里没能同步给主进程的部分。 */
interface Unsynced {
  doc: boolean;
  notes: boolean;
  title?: string;
}

type ChangeSink = (change: Change) => void;

/** 一次还没放完的图片插入（见 beginInsert）：是在哪一篇、哪一次打开里开始的。 */
interface PendingInsert {
  articleId: string;
  epoch: number;
}
type ErrorSink = (message: string) => void;

/** “复制为引用”的结果：引了选中的那段话 / 引了整篇文章 / 这篇文章还是空的，没有可引的 / 屏幕上没有文章。 */
export type CopyCitation = 'passage' | 'entry' | 'empty' | 'none';

// ---------------------------------------------------------------------------
// 把 JSON 变成文档节点；遇到不认识的内容时尽量保住文字
// ---------------------------------------------------------------------------

function sanitizeJson(schema: Schema, node: DocJson): DocJson[] {
  const type = schema.nodes[node.type];
  const children = Array.isArray(node.content) ? node.content.flatMap((c) => sanitizeJson(schema, c)) : undefined;
  if (!type) {
    // 不认识的节点：行内的丢掉，块级的把其中的文字保留为普通段落。
    if (!children) return [];
    return children;
  }
  const out: DocJson = { type: node.type };
  if (node.attrs) out.attrs = node.attrs;
  if (typeof node.text === 'string') out.text = node.text;
  if (children) out.content = children;
  if (Array.isArray(node.marks)) {
    const marks = node.marks.filter((m) => m && schema.marks[m.type]);
    if (marks.length) out.marks = marks;
  }
  return [out];
}

export function buildDoc(schema: Schema, json: DocJson): { node: PMNode; exact: boolean } {
  try {
    const node = schema.nodeFromJSON(json);
    node.check();
    return { node, exact: true };
  } catch {
    /* 继续尝试修复 */
  }
  try {
    const cleaned = sanitizeJson(schema, json)[0];
    if (cleaned) {
      const node = schema.nodeFromJSON(cleaned);
      node.check();
      return { node, exact: false };
    }
  } catch {
    /* 继续 */
  }
  const lines = docToLines(json);
  const paragraphs = (lines.length ? lines : ['']).map((line) => {
    const text = line.split('\n').join(' ');
    return schema.node('paragraph', { textAlign: DEFAULT_ALIGN }, text ? [schema.text(text)] : []);
  });
  return { node: schema.node('doc', null, paragraphs), exact: false };
}

// ---------------------------------------------------------------------------

export class EditorController {
  /** 编辑器挂在这个元素里；界面组件把它插入到页面合适的位置。 */
  readonly host: HTMLDivElement;
  readonly editor: Editor;

  private currentId: string | null = null;
  private degraded = false;
  private openToken = 0;
  /** 当前文章的标题：用户看到的最新值（可能还没同步过去）。 */
  private titleNow = '';

  private readonly stash = new Map<string, StashEntry>();
  /**
   * 同步失败的文章：它们最新的内容只在界面这边（编辑器里，或者暂存的状态里）。
   * 这些内容不能丢，也不能被主进程那份旧的悄悄盖掉；保存和关闭之前要让用户知道。
   */
  private readonly unsynced = new Map<string, Unsynced>();
  private scroller: HTMLElement | null = null;

  private pendingDoc = false;
  private pendingNotes = false;
  private pendingTitle: string | null = null;
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSince = 0;
  private inflight: Promise<void> = Promise.resolve();
  /** 已经不存在的文章（被永久删除、被清掉的空白草稿）：迟到的同步结果与它们无关了。 */
  private readonly forgotten = new Set<string>();
  private unsyncedIdsCache: readonly string[] = [];
  private onTitle: (title: string) => void = () => undefined;
  /** 每次整体重置加一：重置之前发出去的同步，结果回来时已经不作数。 */
  private epoch = 0;

  /**
   * 格式刷取下来的那份格式（“复制格式”取的也是它）。它只在内存里，不属于哪一篇文章：可以从一篇刷到另一篇。
   * 文件关闭、还原、恢复之后作废（见 reset）。
   */
  private picked: PaintFormat | null = null;
  /** 格式刷是不是正拿在手里。 */
  private brush: PainterMode | null = null;
  /** 拿着刷子在正文里按下鼠标时，屏幕上是哪一篇：松开时得还是这一篇才刷。没有按着时是 null。 */
  private pressedIn: string | null = null;
  /**
   * 鼠标刷的上一笔：刷之前、刷完之后编辑器各是什么状态（什么都没改的，两个是同一个），刷它的是不是刷一次就放下的刷子。
   * 连着点的下一下靠它把这一笔收回去（见 painterPress）。接着在正文里按下鼠标、换了一篇文章、重新拿起刷子，它就不作数了。
   */
  private stroke: { before: EditorState; after: EditorState; once: boolean } | null = null;

  /**
   * “复制为引用”记下的那一处。和格式刷取下来的格式一样只在内存里：可以粘贴到任何一篇文章里，粘贴很多次。
   * 文件关闭、还原、恢复之后作废（见 reset）；被引的那篇文章不存在了也作废（见 forget）。
   */
  private heldCite: CiteSource | null = null;
  /** 被引的文章现在叫什么、是哪一天的（由应用层提供；见 connectCitations）。 */
  private citeLookup: (id: string) => CiteTarget | null = () => null;
  /** 用户点了正文里的一处引用。 */
  private onFollow: (cite: CiteSource, after: number) => void = () => undefined;
  /** 用户要打开正文里的一处链接。 */
  private onLink: (href: string) => void = () => undefined;
  /**
   * 右键菜单说的是哪处链接，或者对话框里填好了要写在哪儿。它们开着的时候正文也会变（早先放的图片这时才放进来），它跟着挪。
   */
  private linkSpot: SelectionBookmark | null = null;
  /** 最近一次“把正文滚到某个地方”是第几次：后来的取代先前的（见 scrollTo）。 */
  private scrollToken = 0;

  /** 主进程手里的批注是什么样（写成 JSON），和现在的不一样就要交过去；null：上一次没有交成，不管现在是什么样都得再交。 */
  private notesSynced: string | null = '[]';
  /** 上一次看到的批注。 */
  private notesSeen: readonly PlacedNote[] = [];
  private writing: WritingNote | null = null;
  /** 每一组批注画在哪个元素里（见 notes.ts 的 NotesHost）。 */
  private readonly noteElements = new Map<string, HTMLElement>();
  private notesView: { view: NotesView; json: string } = { view: { groups: [], count: 0, writing: null }, json: '' };

  /** 还没放完的图片插入（号码见 beginInsert）。 */
  private readonly inserts = new Map<number, PendingInsert>();
  private insertSeq = 0;
  /** 刚粘贴的内容：现在是哪一种样子，换成另一种会是什么样。正文一改、光标一动，就没有可换的了。 */
  private pasted: { style: PasteStyle; other: EditorState } | null = null;

  /** 粘贴、拖进正文的图片文件交给谁；正文里点了右键之后怎么办（由应用层注入，见 connectFigures）。 */
  private onFiles: (files: File[], at?: number) => void = () => undefined;
  private onContextMenu: (spec: ContextMenuSpec) => void = () => undefined;

  private readonly listeners = new Set<() => void>();
  private snapshot: EditorSnapshot;
  private emitScheduled = false;
  private statsDoc: PMNode | null = null;
  private stats = { words: 0, chars: 0 };

  private onChange: ChangeSink = () => undefined;
  private onError: ErrorSink = () => undefined;

  constructor() {
    this.host = document.createElement('div');
    this.host.className = 'jp-editor-host';
    this.editor = new Editor({
      element: this.host,
      extensions: createExtensions({
        cite: { lookup: (id) => this.citeLookup(id), follow: (cite, after) => this.citeClicked(cite, after) },
        links: { open: (href) => this.linkClicked(href) },
        painter: { press: (again) => this.painterPress(again), release: () => this.painterRelease() },
        paste: { paste: (tr, rich) => this.paste(tr, rich) },
        images: { insertFiles: (files, at) => this.onFiles(files, at) },
        notes: { element: (key) => this.noteElement(key) },
      }),
      content: EMPTY_DOC,
      editable: false,
      injectCSS: false,
      // 只保留“行首输入 - 或 1. 自动变成列表”这类规则；不把 *星号* 之类自动变成格式。
      enableInputRules: ['bulletList', 'orderedList'],
      enablePasteRules: false,
      editorProps: {
        attributes: { class: 'jp-doc', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' },
        handleDOMEvents: { contextmenu: (view, event) => this.contextMenu(view, event) },
      },
    });
    this.editor.on('update', () => {
      this.pasted = null;
      this.markDocPending();
    });
    this.editor.on('selectionUpdate', () => (this.pasted = null));
    this.editor.on('transaction', ({ transaction, appendedTransactions }) => {
      for (const { mapping } of [transaction, ...appendedTransactions]) this.linkSpot = this.linkSpot?.map(mapping) ?? null;
      this.followTitle(transaction);
      this.noticeNotes();
      this.scheduleEmit();
    });
    this.editor.on('focus', () => this.scheduleEmit());
    this.editor.on('blur', () => {
      this.scheduleEmit();
      void this.flush();
    });
    this.snapshot = this.computeSnapshot();
  }

  /** 由应用层注入：同步结果交给谁、出错了告诉谁。 */
  /** onTitle：标题被程序改了（撤销 / 重做“恢复历史版本”那一步），界面上的标题框要跟着变。 */
  connect(onChange: ChangeSink, onError: ErrorSink, onTitle?: (title: string) => void): void {
    this.onChange = onChange;
    this.onError = onError;
    if (onTitle) this.onTitle = onTitle;
  }

  /**
   * 由应用层注入：引用要显示被引文章的标题、日期（lookup）；用户点了一处引用之后去哪儿（follow）。
   * after 是那处引用后面紧挨着的位置：跳回来时光标放回这里。
   */
  connectCitations(lookup: (id: string) => CiteTarget | null, follow: (cite: CiteSource, after: number) => void): void {
    this.citeLookup = lookup;
    this.onFollow = follow;
    refreshCitations();
  }

  setScroller(el: HTMLElement | null): void {
    this.scroller = el;
  }

  /**
   * 界面语言换了：编辑器里的占位提示（“在这里开始写…”）是装饰，只在视图更新时重画。
   * 发一个什么都不改、也不进撤销历史的事务，让它按新语言重画一次。
   * 引用显示的日期、括号、书名号也跟着语言走，一并重画。
   */
  relabel(): void {
    const view = this.editor.view;
    view.dispatch(view.state.tr.setMeta('addToHistory', false));
    refreshCitations();
    relabelImages();
  }

  get articleId(): string | null {
    return this.currentId;
  }

  /** 内容整体换过几次（文件关闭、放弃全部修改、恢复；见 reset）。只是看：两次看到的不一样，说明这期间屏幕上的内容整个换掉了。 */
  get contentEpoch(): number {
    return this.epoch;
  }

  // ---- 状态订阅 -------------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): EditorSnapshot => this.snapshot;

  private scheduleEmit(): void {
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    queueMicrotask(() => {
      this.emitScheduled = false;
      this.emitNow();
    });
  }

  private emitNow(): void {
    this.snapshot = this.computeSnapshot();
    for (const fn of [...this.listeners]) fn();
  }

  private computeSnapshot(): EditorSnapshot {
    const editor = this.editor;
    const state = editor.state;
    const { selection, doc } = state;

    if (this.statsDoc !== doc) {
      const s = countText(plainText(doc, 0, doc.content.size));
      this.stats = { words: s.words, chars: s.chars };
      this.statsDoc = doc;
    }
    let selWords = 0;
    let selChars = 0;
    if (!selection.empty) {
      const s = countText(selectedText(doc, selection));
      selWords = s.words;
      selChars = s.chars;
    }

    /** 选中的每一截文字（没有选区，就是接下来在光标处输入的文字）带着哪些标记。 */
    const runs: (readonly Mark[])[] = selection.empty ? [state.storedMarks ?? selection.$from.marks()] : [];
    if (!selection.empty) {
      for (const { $from, $to } of selection.ranges) {
        doc.nodesBetween($from.pos, $to.pos, (node) => {
          if (!node.isText) return runs.length < 4000;
          runs.push(node.marks);
          return false;
        });
      }
    }
    /** 它们的某一项格式：都没有是 null，各处不一样是 'mixed'。 */
    const common = <T>(mark: string, attr: string): T | null | 'mixed' => {
      const values = new Set(runs.map((marks) => (marks.find((m) => m.type.name === mark)?.attrs[attr] as T | undefined) ?? null));
      return values.size > 1 ? 'mixed' : ([...values][0] ?? null);
    };

    const align = selectionAlign(state);

    let cite: EditorSnapshot['cite'] = null;
    for (const { node } of citationsAt(state)) {
      const style = citeStyle(node.attrs);
      if (cite === null) cite = { count: 1, target: sourceOf(node).target, ...style };
      else {
        cite.count++;
        if (cite.show !== style.show) cite.show = 'mixed';
        if (cite.paren !== style.paren) cite.paren = 'mixed';
      }
    }

    const fig = figureAt(selection);
    const figure: EditorSnapshot['figure'] = fig && {
      kind: fig.node.firstChild!.type.name,
      align: isFigureAlign(fig.node.attrs.align) ? fig.node.attrs.align : 'center',
      selected: selection instanceof NodeSelection,
      caption: inCaption(selection),
    };

    const find = getFindState(state);
    return {
      articleId: this.currentId,
      editable: editor.isEditable,
      degraded: this.degraded,
      focused: editor.isFocused,
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      underline: editor.isActive('underline'),
      strike: editor.isActive('strike'),
      bulletList: editor.isActive('bulletList'),
      orderedList: editor.isActive('orderedList'),
      align,
      fontFamily: common<string>('textStyle', 'fontFamily'),
      fontSize: common<number>('textStyle', 'fontSize'),
      textColor: common<ColorName>('textColor', 'color'),
      highlight: common<ColorName>('highlight', 'color'),
      painter: this.brush,
      paste: this.pasted,
      canUndo: undoDepth(state) > 0,
      canRedo: redoDepth(state) > 0,
      syncFailed: this.currentId !== null && this.unsynced.has(this.currentId),
      unsynced: this.unsyncedList(),
      words: this.stats.words,
      chars: this.stats.chars,
      selWords,
      selChars,
      cite,
      heldCite: this.heldCite,
      figure,
      table: tableState(state),
      chat: chatState(state),
      findQuery: find.query,
      findCount: find.matches.length,
      findActive: find.active,
      notes: this.viewNotes(state),
    };
  }

  // ---- 与主进程同步 ---------------------------------------------------------

  private markDocPending(): void {
    // 只读状态（回收站里的文章、含未知内容而降级打开的文章）下，正文的任何变化都不往回写。
    if (this.currentId === null || !this.editor.isEditable) return;
    this.pendingDoc = true;
    this.scheduleSync();
  }

  /** 标题输入框的内容变了。 */
  setTitle(title: string): void {
    if (this.currentId === null) return;
    this.titleNow = title;
    this.pendingTitle = title;
    this.scheduleSync();
  }

  /** 当前文章的标题（含还没同步过去的输入）。 */
  get title(): string {
    return this.titleNow;
  }

  private scheduleSync(): void {
    const now = Date.now();
    if (this.syncTimer === null) this.pendingSince = now;
    else clearTimeout(this.syncTimer);
    const delay = Math.max(0, Math.min(SYNC_DELAY_MS, this.pendingSince + SYNC_MAX_WAIT_MS - now));
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void this.flush();
    }, delay);
  }

  get hasPending(): boolean {
    return this.pendingDoc || this.pendingNotes || this.pendingTitle !== null;
  }

  /**
   * 立刻把还没同步的内容发给主进程。
   * 文档内容是在调用的这一刻“同步地”取出来的，所以之后马上切换文章也不会串。
   */
  flush(): Promise<void> {
    if (this.syncTimer !== null) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    const id = this.currentId;
    if (id === null || !this.hasPending) return this.inflight;

    const input: ArticleInput = {};
    if (this.pendingDoc) input.doc = this.editor.getJSON() as DocJson;
    if (this.pendingNotes) {
      input.notes = this.notes;
      this.notesSynced = JSON.stringify(input.notes);
    }
    if (this.pendingTitle !== null) input.title = this.pendingTitle;
    this.pendingDoc = false;
    this.pendingNotes = false;
    this.pendingTitle = null;

    const epoch = this.epoch;
    /** 这次同步的结果是不是已经没有意义了：发出之后会话被整体换过，或者这篇文章已经不存在。 */
    const stale = (): boolean => epoch !== this.epoch || this.forgotten.has(id);
    const send = api.updateArticle(id, input).then(
      (change) => {
        if (!stale()) this.noteSynced(id, input);
        this.onChange(change);
      },
      (err: unknown) => {
        const code = errorCode(err);
        // 文件刚被关闭、文章刚被删除时，迟到的同步可以安全地忽略。
        // （不然会给一篇已经不存在的文章记上“没同步”，之后每次保存、关闭都多一次警告。）
        if (code === 'NO_SESSION' || code === 'NOT_FOUND' || stale()) return;
        reportError('sync', err);
        this.noteFailed(id, input);
        this.onError(t().actions.syncFailed(errorMessage(err)));
      },
    );
    this.inflight = this.inflight.then(() => send);
    return this.inflight;
  }

  /** 等所有已经发出去的同步都有了结果。 */
  settled(): Promise<void> {
    return this.inflight;
  }

  private noteSynced(id: string, input: ArticleInput): void {
    const u = this.unsynced.get(id);
    if (!u) return;
    // 后发的同步成功了：它带着更新的内容，之前失败的那一部分也就作数了。
    if (input.doc) u.doc = false;
    if (input.notes) u.notes = false;
    if (input.title !== undefined) delete u.title;
    if (!u.doc && !u.notes && u.title === undefined) this.unsynced.delete(id);
    this.scheduleEmit();
  }

  private noteFailed(id: string, input: ArticleInput): void {
    const u = this.unsynced.get(id) ?? { doc: false, notes: false };
    if (input.doc) u.doc = true;
    if (input.notes) u.notes = true;
    if (input.title !== undefined) u.title = input.title;
    this.unsynced.set(id, u);
    // 文章还在屏幕上：内容就在编辑器里，下次有改动、切换文章或保存时会再试。
    // 已经切走了的：内容在暂存的状态里，重新打开它时再试（见 open）。
    if (this.currentId === id) {
      if (input.doc) this.pendingDoc = true;
      if (input.notes) this.requeueNotes();
      // 重新排队的是标题框里**现在**的标题，不是失败那次带的：这期间用户可能又改过标题，
      // 而且新标题可能已经随后一次同步发出去了（那样的话 pendingTitle 是空的，却不代表“没有更新的”）。
      if (input.title !== undefined) this.pendingTitle = this.titleNow;
    }
    this.scheduleEmit();
  }

  /** 有没有文章的修改没能交给主进程。 */
  get hasUnsynced(): boolean {
    return this.unsynced.size > 0;
  }

  /** 没同步成功的文章列表；内容没变时返回同一个数组对象（界面据此决定要不要重画）。 */
  private unsyncedList(): readonly string[] {
    const ids = [...this.unsynced.keys()];
    const old = this.unsyncedIdsCache;
    if (ids.length !== old.length || ids.some((id, i) => id !== old[i])) this.unsyncedIdsCache = ids;
    return this.unsyncedIdsCache;
  }

  /** 供界面订阅：只在列表真的变了时才换对象。 */
  getUnsynced = (): readonly string[] => this.snapshot.unsynced;

  isUnsynced(id: string): boolean {
    return this.unsynced.has(id);
  }

  unsyncedIds(): string[] {
    return [...this.unsynced.keys()];
  }

  // ---- 切换文章 -------------------------------------------------------------

  private stashCurrent(): void {
    const id = this.currentId;
    if (id === null) return;
    this.stash.delete(id);
    // 查找高亮属于查找条，不跟着文章走：暂存之前去掉。跳到原文时标出的那段话也一样，下次打开不该还标着。
    // 还没放进来的图片的标记也一样：那些图片不会再放进这一篇了，转一圈回来也不会（finishInsert 找不到它们，就说“换了一篇文章”）。
    // 正开着的、改一条消息的日期和时间的输入框也收起来。
    this.stash.set(id, { state: stripTimeEdit(stripPending(stripPassage(stripFind(this.editor.state)))), scrollTop: this.scroller?.scrollTop ?? 0 });
    for (const [token, pending] of this.inserts) if (pending.articleId === id) this.inserts.delete(token);
    if (this.stash.size <= STASH_LIMIT) return;
    for (const key of [...this.stash.keys()]) {
      if (this.stash.size <= STASH_LIMIT) break;
      // 没同步成功的不能扔：暂存的状态是它最新内容的唯一一份。
      if (key !== id && !this.unsynced.has(key)) this.stash.delete(key);
    }
  }

  private clearPending(): void {
    if (this.syncTimer !== null) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.pendingDoc = false;
    this.pendingNotes = false;
    this.pendingTitle = null;
  }

  private emptyState(): EditorState {
    return this.freshState(buildDoc(this.editor.schema, EMPTY_DOC).node);
  }

  private freshState(doc: PMNode): EditorState {
    return EditorState.create({ doc, plugins: this.editor.state.plugins });
  }

  private swap(state: EditorState, editable: boolean): void {
    this.writing = null;
    this.pasted = null;
    this.stroke = null;
    this.linkSpot = null;
    this.notesSeen = notesIn(state).placed;
    this.notesSynced = JSON.stringify(writtenNotes(state, null));
    this.editor.view.updateState(state);
    if (this.editor.isEditable !== editable) this.editor.setEditable(editable, false);
    this.statsDoc = null;
    this.emitNow();
  }

  /**
   * 打开一篇文章（id 为 null 表示什么都不打开）。
   *
   * 向主进程要内容需要一点时间；这期间屏幕上仍然是原来那篇文章，照常可以编辑（敲的字算它的）。
   * 内容到了之后，编辑器“一次换过去”，并在同一时刻（同步地）调用 onShow——
   * 界面上“当前是哪一篇、标题是什么”要和编辑器一起换，中间不能有“标题是新文章、正文还是旧文章”的时间。
   *
   * 返回 false 表示这次打开被后来的操作取代了，屏幕上不是这一篇。出错时抛出，屏幕上保持原样。
   */
  async open(id: string | null, onShow?: (meta: ArticleMeta | null) => void): Promise<boolean> {
    const token = ++this.openToken;
    // 要打开的就是屏幕上这一篇：屏幕上的就是最新的，不需要（也不能）拿主进程的回复来重建——
    // 回复在路上的这段时间里用户可能又敲了字。
    if (id !== null && id === this.currentId) return true;

    await this.flush();
    if (token !== this.openToken) return false;
    const full = id === null ? null : await api.getArticle(id);
    if (token !== this.openToken) return false; // 期间又切到了别的文章

    this.finishNote(); // 批注写到一半换了文章：写到哪儿算哪儿
    void this.flush(); // 等待期间如果又敲了字，先交出去（内容是这一刻同步取出来的）
    this.stashCurrent();
    this.clearPending();
    this.currentId = id;

    if (!full || id === null) {
      this.degraded = false;
      this.titleNow = '';
      this.swap(this.emptyState(), false);
      onShow?.(null);
      return true;
    }

    // 之前打开过：沿用那时的状态（光标、撤销历史），前提是它确实与主进程的内容一致；
    // 如果它里面有没能同步成功的修改，那它比主进程那份新，更要留着。
    const lost = this.unsynced.get(id);
    let entry = this.stash.get(id);
    if (entry && !lost?.doc && !lost?.notes && JSON.stringify(entry.state.doc.toJSON()) !== JSON.stringify(full.doc)) entry = undefined;

    let state: EditorState;
    if (entry) {
      state = entry.state;
      this.degraded = false;
    } else {
      const built = buildDoc(this.editor.schema, full.doc);
      state = this.freshState(built.node);
      this.degraded = !built.exact;
    }
    const sameNotes = lost?.notes || JSON.stringify(writtenNotes(state, null)) === JSON.stringify(full.notes);
    if (!entry || !sameNotes) state = state.apply(changeNotes(state.tr, { placed: placeNotes(state.doc, full.notes) }));
    this.titleNow = lost?.title ?? full.meta.title;
    this.swap(this.withNotesShown(state), full.meta.deletedAt === null && !this.degraded);
    if (lost) {
      // 把上次没交成的部分重新排上队。
      this.pendingDoc = lost.doc && entry !== undefined;
      if (lost.notes && entry) this.requeueNotes();
      this.pendingTitle = lost.title ?? null;
      if (this.hasPending) this.scheduleSync();
      else this.unsynced.delete(id);
    }
    onShow?.(full.meta);

    const top = entry?.scrollTop ?? 0;
    this.scrollTo(() => {
      if (this.scroller && this.currentId === id) this.scroller.scrollTop = top;
    });
    return true;
  }

  /**
   * 把正文滚到某个地方：当场滚一次，下一帧再滚一次（页面上别的东西——比如回收站的提示条——这时才排好版）。
   * 后来的取代先前的：刚打开一篇文章、紧接着要跳到其中被引的那段话时，“回到上次看到的位置”的那一下就不再做了。
   */
  private scrollTo(run: () => void): void {
    const token = ++this.scrollToken;
    const attempt = (): void => {
      try {
        run();
      } catch {
        /* 编辑器还没有挂到页面上 */
      }
    };
    attempt();
    requestAnimationFrame(() => {
      if (token === this.scrollToken) attempt();
    });
  }

  /** 取消还在路上的“打开”请求（屏幕上保持现在这一篇）。 */
  cancelOpen(): void {
    this.openToken++;
  }

  /** 文件关闭、还原、恢复之后：之前记住的所有编辑状态都作废。 */
  reset(): void {
    this.openToken++;
    this.epoch++;
    this.clearPending();
    this.stash.clear();
    this.unsynced.clear();
    this.forgotten.clear();
    this.currentId = null;
    this.degraded = false;
    this.titleNow = '';
    // 格式刷也放下：它取的格式来自一份已经作废的内容。
    this.picked = null;
    this.brush = null;
    this.pressedIn = null;
    // 复制的引用同样作废：它指着的文章、那段话都可能不在了。连同文字一起复制出去的那些引用也一样（见 citation.ts 的 carry）。
    this.heldCite = null;
    dropCarried();
    // 图片：页面上缓存的那些、复制出去还没粘贴的那些，都属于刚才那份内容（见 images.ts）。
    resetImages();
    this.inserts.clear();
    this.swap(this.emptyState(), false);
  }

  /** 某篇文章不存在了（被永久删除）：丢掉关于它的一切；它正在屏幕上的话，屏幕清空。别的文章不受影响。 */
  forget(id: string): void {
    this.forgotten.add(id);
    this.stash.delete(id);
    if (this.unsynced.delete(id)) this.scheduleEmit();
    // 复制了还没粘贴的引用要是指着它，也不能再用了。
    if (this.heldCite?.target === id) {
      this.heldCite = null;
      this.scheduleEmit();
    }
    if (this.currentId !== id) return;
    this.clearPending();
    this.currentId = null;
    this.degraded = false;
    this.titleNow = '';
    this.swap(this.emptyState(), false);
  }

  /** 用户明确要求编辑一篇“降级打开”的文章。 */
  forceEditable(): void {
    this.degraded = false;
    this.editor.setEditable(true, false);
    this.emitNow();
  }

  setEditable(editable: boolean): void {
    if (this.editor.isEditable !== editable) {
      this.editor.setEditable(editable && !this.degraded, false);
      this.emitNow();
    }
  }

  // ---- 编辑命令 -------------------------------------------------------------

  focus(position?: 'start' | 'end'): void {
    // TipTap 自己的 focus 要到下一帧才真正把焦点移过去；这一帧里敲的字会落在原来的地方
    // （例如在标题框里按完回车紧接着打的字）。所以先当场把焦点移过去，再让它摆好光标。
    try {
      this.editor.view.focus();
    } catch {
      /* 编辑器还没有挂到页面上 */
    }
    // 开头是横线的，到它下面的第一行：光标落在横线上就是选中了它，接着打的字会把它换掉
    this.editor.commands.focus(position === 'start' ? Selection.findFrom(this.editor.state.doc.resolve(0), 1, true)?.from : position);
  }

  /** 选中整篇正文，焦点也移过去：接着打字、删除，动的就是它。只读的文章也能选，好复制。 */
  selectAll(): void {
    const { view } = this.editor;
    // 只读的正文拿不到焦点，编辑器也就不把选中的标在页面上：这里替它标
    if (!view.editable) getSelection()?.selectAllChildren(view.dom);
    view.focus();
    this.editor.commands.selectAll();
  }

  /**
   * 现在能不能改正文。工具栏在只读时本来就是灰的，但菜单和快捷键不看工具栏——
   * 所以每个会改内容的命令都在这里再把一道关。
   */
  private get canEdit(): boolean {
    return this.currentId !== null && this.editor.isEditable;
  }

  undo(): void {
    if (!this.canEdit) return;
    this.editor.chain().focus().undo().run();
  }

  redo(): void {
    if (!this.canEdit) return;
    this.editor.chain().focus().redo().run();
  }

  toggle(cmd: ToggleCommand): void {
    if (!this.canEdit) return;
    const chain = this.editor.chain().focus();
    if (cmd === 'bulletList') chain.toggleBulletList().run();
    else if (cmd === 'orderedList') chain.toggleOrderedList().run();
    else chain.toggleMark(cmd).run(); // 其余四个就是标记的名字
  }

  indent(dir: 1 | -1): void {
    if (!this.canEdit) return;
    // 调整缩进会改动文档结构；把“接下来要用的格式”（刚点的加粗等）带过去，和改对齐方式时一样。
    const pending = this.editor.state.storedMarks;
    const base = this.editor.chain().focus();
    const chain = dir === 1 ? base.sinkListItem('listItem') : base.liftListItem('listItem');
    chain
      .command(({ tr }) => {
        if (pending) tr.ensureMarks(pending);
        return true;
      })
      .run();
  }

  /** 设置对齐方式：按的是哪种就是哪种（和 ⇧⌘L / ⇧⌘E / ⇧⌘R / ⇧⌘J 一样）。 */
  setAlign(align: Align): void {
    if (!this.canEdit) return;
    this.editor.chain().focus().setTextAlign(align).run();
  }

  /** 设置字体；null 表示恢复默认。 */
  setFontFamily(value: string | null): void {
    if (!this.canEdit) return;
    const family = value === null ? null : sanitizeFontFamily(value);
    this.editor.chain().focus().command(({ tr }) => setFont(tr, 'fontFamily', family)).run();
  }

  /** 设置字号（磅）；null 表示恢复默认。 */
  setFontSize(pt: number | null): void {
    if (!this.canEdit) return;
    const size = pt === null ? null : normalizePt(pt);
    this.editor.chain().focus().command(({ tr }) => setFont(tr, 'fontSize', size)).run();
  }

  /** 设置字的颜色（textColor）、底色（highlight）；null 表示恢复默认。 */
  setColor(mark: ColorMark, color: ColorName | null): void {
    if (!this.canEdit) return;
    const chain = this.editor.chain().focus();
    (color ? chain.setMark(mark, { color }) : chain.unsetMark(mark)).run();
  }

  clearFormat(): void {
    if (!this.canEdit) return;
    this.editor
      .chain()
      .focus()
      .unsetAllMarks()
      .setTextAlign(DEFAULT_ALIGN) // 段落回到默认对齐状态
      .command(({ tr }) => {
        // 没有选区时：接下来输入的文字也不带任何格式。
        if (tr.selection.empty) tr.ensureMarks([]);
        return true;
      })
      .run();
  }

  // ---- 粘贴（规则见 paste.ts） ----------------------------------------------

  /** 粘贴：先放纯文本的（tr），独立成一步撤销。rich：带着原来的格式会是什么样；剪贴板上没有格式的是 null。 */
  private paste(tr: Transaction, rich: EditorState | null): void {
    if (!this.canEdit) return;
    const { view } = this.editor;
    dispatchStep(view, tr);
    this.pasted = rich && !rich.doc.eq(view.state.doc) ? { style: 'plain', other: rich } : null;
  }

  /** 把刚粘贴的内容换成另一种样子，也独立成一步撤销。还可以再换回来。 */
  setPasteStyle(style: PasteStyle): void {
    const { pasted } = this;
    if (!this.canEdit || !pasted || pasted.style === style) return;
    const { view } = this.editor;
    const now = view.state;
    dispatchStep(view, turnInto(now, pasted.other));
    this.pasted = { style, other: now };
  }

  /** 光标在窗口里的位置。 */
  caretBox(): { left: number; bottom: number } {
    const { view } = this.editor;
    return view.coordsAtPos(view.state.selection.head);
  }

  /** 就要现在这样，不换了。返回原来是不是还可以换。 */
  keepPaste(): boolean {
    if (!this.pasted) return false;
    this.pasted = null;
    this.emitNow();
    return true;
  }

  // ---- 格式刷 --------------------------------------------------------------
  //
  // 两种用法共用同一份取下来的格式（规则见 painter.ts）：
  //   - 工具栏上的刷子：点一下拿起（同时取下光标处或选区的格式），在正文里用鼠标选中哪里就刷到哪里，
  //     刷一次就放下；双击则一直拿着，直到按 Esc 或再点一次按钮。
  //   - 菜单 / 快捷键的“复制格式”“粘贴格式”：取一次，可以粘贴很多次。

  /** 取下光标处（或选区）的格式。只是看、不改内容，所以只读的文章也可以取。返回取到了没有。 */
  copyFormat(): boolean {
    if (this.currentId === null) return false;
    this.picked = pickFormat(this.editor.state);
    return true;
  }

  /**
   * 把取下来的格式刷到选区上（没有选区就是光标挨着的那个词）。
   * 返回 readonly：这篇文章现在不能改；nothing：还没有取过格式；done：刷了（本来就是这个格式的话，什么都不会变）。
   */
  pasteFormat(): 'done' | 'readonly' | 'nothing' {
    if (!this.canEdit) return 'readonly';
    if (!this.picked) return 'nothing';
    this.paint(this.picked);
    this.editor.commands.focus();
    return 'done';
  }

  /** 把一份格式刷到当前选区上，独立成一步撤销。什么都不会变的话，不留下任何痕迹（不占撤销的一步，也不算改动）。 */
  private paint(format: PaintFormat): void {
    const view = this.editor.view;
    const tr = paintTransaction(view.state, format);
    if (!tr) return;
    view.dispatch(closeHistory(tr));
    if (tr.docChanged) this.closeUndoGroup(); // 接下来的输入另起一步
  }

  /** 拿起格式刷：取下光标处（或选区）的格式；之后在正文里用鼠标选中哪里，就把格式刷到哪里。 */
  startPainter(mode: PainterMode): void {
    if (!this.canEdit) return;
    this.picked = pickFormat(this.editor.state);
    this.brush = mode;
    this.pressedIn = null;
    this.stroke = null;
    this.editor.commands.focus();
    this.emitNow();
  }

  /** 放下格式刷（取下来的格式还留着，“粘贴格式”照样能用）。返回原来是不是拿着。 */
  stopPainter(): boolean {
    if (this.brush === null) return false;
    this.brush = null;
    this.pressedIn = null;
    this.emitNow();
    return true;
  }

  /**
   * 鼠标在正文里按下了（由 painter.ts 的插件调用）。返回 true 表示这一下是刷子的一笔、这篇文章也能改：等这一下松开就刷。
   * 只读的文章刷不了：在它上面点来点去不算用掉刷子。
   *
   * again：连着点的第二下、第三下。它和前一下是同一笔：先收回前一下刷的，松开时再刷这一下选中的那个词、那一整段。
   * 不收回的话，前一下改了对齐，字都挪了地方，同一个位置上已经是另一个词，双击就会把它也刷上；
   * 而且双击选中的是一个词，照规矩不带对齐，第一下（光标停在段里，带对齐）改的对齐也不该留下。
   * 刷一次就放下的刷子在前一下松开时已经放下了，这一下照样算它的：双击刷的是那个词，三击刷的是那一整段。
   */
  painterPress(again = false): boolean {
    const last = this.stroke;
    this.stroke = null;
    const same = again && last !== null && (this.brush !== null || last.once);
    this.pressedIn = (this.brush !== null || same) && this.canEdit ? this.currentId : null;
    if (same && this.pressedIn !== null) this.takeBack(last);
    return this.pressedIn !== null;
  }

  /**
   * 收回鼠标刷的上一笔，就当它没有刷过：正文、选区、撤销历史都回到刷之前的样子。
   * 不走“撤销”：那会留下一步“重做”，接着的这一下要是什么都没改（双击的词本来就是样板的样子），“重做”就凭空亮了，按下去改的是没人要改的对齐。
   * 那一笔之后正文又变过的，不收回。正文没变、别的状态变过的（比如正有一张图片在放进来），换回去会把它丢掉：这时才用撤销退回去。
   */
  private takeBack({ before, after }: { before: EditorState; after: EditorState }): void {
    const { view } = this.editor;
    const changed = before.doc !== after.doc;
    if (view.state === after && before !== after) {
      view.updateState(before);
      if (changed) this.markDocPending(); // 没有事务，编辑器不会说“正文变了”：自己排上队交给主进程
      this.noticeNotes();
      this.scheduleEmit();
    } else if (changed && view.state.doc === after.doc) undoNoScroll(view.state, view.dispatch);
  }

  /** 那一下松开了：这时的选区（或光标）就是要刷的地方。 */
  painterRelease(): void {
    const pressedIn = this.pressedIn;
    this.pressedIn = null;
    // 按下之后屏幕上换了一篇（切换文章的内容正好这时候到），或者这一篇变得不能改了（正在被删除）：
    // 现在的选区不是用刷子选出来的，这一下不算，刷子还拿着。（按下之后放下了刷子的，pressedIn 已经清掉了。）
    if (!this.picked || pressedIn === null || pressedIn !== this.currentId || !this.canEdit) return;
    const { view } = this.editor;
    const before = view.state;
    this.paint(this.picked);
    const once = this.brush !== 'sticky'; // 刷一次就放下的那种：正拿着，或者连着点的前一下刚放下
    if (this.brush === 'once') this.stopPainter();
    this.stroke = { before, after: view.state, once };
  }

  // ---- 引用 ----------------------------------------------------------------
  //
  // 引用是正文里的一个行内节点，规则见 citation.ts。这里是“怎么引”：
  //   - 复制为引用：记下屏幕上这篇文章（选中了一段话就连这段话一起）。只是看、不改内容，只读的文章也可以引。
  //   - 粘贴引用：把记下的那一处插到光标处。可以换一篇文章再粘贴，也可以粘贴很多次。
  // 被引的文章不会因此有任何改动。

  /**
   * 记下屏幕上这篇文章作为要引用的对象：选中了一段话，引的就是这段话；没有选中，引的是整篇文章。
   * whole：不管选区，就引整篇文章。
   */
  copyCitation(whole = false): CopyCitation {
    const id = this.currentId;
    if (id === null) return 'none';
    const { doc, selection } = this.editor.state;
    const passage = whole || selection.empty ? null : passageAt(doc, selection.from, selection.to);
    // 标题和正文都还空着：没有什么可引的。（这样的新文章一离开就会被清掉，引了它也只会留下一处“已不存在”。）
    if (!passage && this.titleNow.trim() === '' && isBlankDoc(doc)) return 'empty';
    this.heldCite = { target: id, ...(passage ?? { quote: null, before: '', after: '' }) };
    this.emitNow();
    return passage ? 'passage' : 'entry';
  }

  /**
   * 把复制的那处引用插到光标处（有选区就替换掉选区），显示成 style 那样；独立成一步撤销。
   * 它像一个字一样接在文字里：光标处是什么字体、字号、加粗，它就是什么。
   * 返回 readonly：这篇文章现在不能改；nothing：还没有复制过引用；done：插进去了。
   */
  pasteCitation(style: CiteStyle): 'done' | 'readonly' | 'nothing' {
    if (!this.canEdit) return 'readonly';
    const held = this.heldCite;
    const type = this.editor.schema.nodes.citation;
    if (!held || !type) return 'nothing';
    const view = this.editor.view;
    const tr = view.state.tr.replaceSelectionWith(type.create({ ...held, ...style })).scrollIntoView();
    view.dispatch(closeHistory(tr));
    this.closeUndoGroup(); // 接下来的输入另起一步
    this.editor.commands.focus();
    return 'done';
  }

  /**
   * 把选区碰到的引用（光标紧挨着的那一处，或者选中的每一处）换一种显示方式；独立成一步撤销。
   * 什么都不会变的话，不留下任何痕迹。
   */
  setCiteStyle(patch: Partial<CiteStyle>): void {
    if (!this.canEdit) return;
    const view = this.editor.view;
    const state = view.state;
    const tr = state.tr;
    for (const { pos, node } of citationsAt(state)) {
      // 比的是节点里实际存着的值：这样一个不认识的写法（以后的版本加的）也会被换成选中的这一种。
      if (patch.show !== undefined && node.attrs.show !== patch.show) tr.setNodeAttribute(pos, 'show', patch.show);
      if (patch.paren !== undefined && node.attrs.paren !== patch.paren) tr.setNodeAttribute(pos, 'paren', patch.paren);
    }
    if (!tr.docChanged) return;
    // 改节点会让“接下来要用的格式”（刚点的加粗等）失效：带过去，和调整缩进时一样。
    if (state.storedMarks) tr.ensureMarks(state.storedMarks);
    view.dispatch(closeHistory(tr));
    this.closeUndoGroup();
  }

  /** 用户点了正文里的一处引用（由 citation.ts 的插件调用）。返回 true 表示这一下用来跳转了。 */
  private citeClicked(cite: CiteSource, after: number): boolean {
    if (this.currentId === null) return false;
    // 格式刷拿在手里、这篇文章也能改：这一下是在刷格式，不是要跳走。
    if (this.brush !== null && this.canEdit) return false;
    this.onFollow(cite, after);
    return true;
  }

  /**
   * 屏幕上这篇就是被引的文章：把被引的那段话标出来、滚到看得见的地方，光标放在它开头。
   * 引的是整篇文章，或者那段话已经找不到了（文章后来改过），就从头看起——这时光标不动，它还在用户上次写到的地方。
   * 返回 false 表示那段话找不到了。
   */
  showPassage(cite: Pick<CiteSource, 'quote' | 'before' | 'after'>): boolean {
    if (this.currentId === null) return false;
    const view = this.editor.view;
    const { doc } = view.state;
    const range = cite.quote === null ? null : locate(doc, cite);
    if (!range) {
      view.dispatch(markPassage(view.state.tr, null)); // 上一次跳转标着的那段话不再标着
      this.scrollTo(() => {
        if (this.scroller) this.scroller.scrollTop = 0;
      });
      return cite.quote === null;
    }
    // 光标只是放在开头，不把这段话选中：选中的话，不小心按一个键就把它整段换掉了。
    view.dispatch(markPassage(view.state.tr.setSelection(TextSelection.create(doc, range.from)), range));
    // 让这段话的开头出现在编辑区上方（上面留出的那一点空当是样式表里 .editor-scroll 的 scroll-padding）。
    this.scrollTo(() => view.dom.querySelector('.jp-cited')?.scrollIntoView({ block: 'start', inline: 'nearest' }));
    return true;
  }

  /**
   * 屏幕上这篇引用了 target：把其中第 nth 处引用标出来、滚到眼前，光标放在它后面。从“被引用”的列表跳过来时用。
   * 没有这一处（列表打开之后正文又改了）：什么都不动。
   */
  showCitation(target: string, nth: number): void {
    const view = this.editor.view;
    const found: number[] = [];
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'citation' && node.attrs.target === target) found.push(pos);
    });
    const from = found[nth];
    if (from === undefined) return;
    const range = { from, to: from + 1 };
    view.dispatch(markPassage(view.state.tr.setSelection(TextSelection.create(view.state.doc, range.to)), range));
    this.scrollTo(() => view.dom.querySelector('.jp-cited')?.scrollIntoView({ block: 'center', inline: 'nearest' }));
  }

  /** 把光标放到正文里的 pos 处（超出范围就取最近的能放光标的地方），并让那里看得见。跳回引用处时用。 */
  revealAt(pos: number): void {
    if (this.currentId === null) return;
    const view = this.editor.view;
    const { doc } = view.state;
    const selection = Selection.near(doc.resolve(Math.max(0, Math.min(pos, doc.content.size))), -1);
    // 只是挪光标：不进撤销历史；跳到原文时标着的那段话也不再标着。
    view.dispatch(markPassage(view.state.tr.setSelection(selection), null));
    this.scrollTo(() => {
      // 光标前面紧挨着的那个东西（跳回来时就是那处引用）；前面是文字的话，取它所在的那一段。
      const { node, offset } = view.domAtPos(selection.head, -1);
      const before = node.childNodes[offset - 1];
      const target = before instanceof Element ? before : node instanceof Element ? node : node.parentElement;
      target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  // ---- 链接（规则见 link.ts） ------------------------------------------------

  /** 由应用层注入：用户要打开一处链接。 */
  connectLinks(open: (href: string) => void): void {
    this.onLink = open;
  }

  /**
   * 在正文里点了右键：菜单上该有跟链接有关的哪几项。at：点着的那处链接的开头；没有点在链接上是 null。
   * 说的是点着的那处，不管选中了多少字；没有点着的，是选中的字里唯一的一处。光标只是紧挨着的不算：点在一行末尾的空白处也会那样。
   */
  linkMenu(at: number | null): ContextMenuSpec['link'] {
    const { doc, selection } = this.editor.state;
    const touched = linksTouched(selection);
    const one = at !== null ? linkAround(TextSelection.create(doc, at, at + 1)) : touched.length === 1 ? touched[0]! : null;
    this.linkSpot = one && TextSelection.create(doc, one.from, one.to).getBookmark();
    return {
      one: one !== null,
      remove: this.canEdit && (one !== null || touched.length > 0),
      insert: this.canEdit && !(selection instanceof NodeSelection) && !(one && one.from <= selection.from && selection.to <= one.to),
    };
  }

  /** 右键菜单说的那处链接；已经没有了是 null。 */
  private get menuLink(): LinkRef | null {
    const spot = this.linkSpot?.resolve(this.editor.state.doc);
    return spot ? linkAround(spot) : null;
  }

  /** 右键菜单说的那处链接的网址。只是看，只读的文章里也可以。 */
  linkHref(): string | null {
    return this.menuLink?.href ?? null;
  }

  /** 去掉选中的字碰到的链接；没有选中字的，去掉右键菜单说的那处。独立成一步撤销。 */
  removeLink(): void {
    const { state } = this.editor;
    const one = this.menuLink;
    const touched = linksTouched(state.selection);
    const tr = unlink(state, touched.length || !one ? touched : [one]);
    if (this.canEdit && tr.docChanged) dispatchStep(this.editor.view, tr);
  }

  /**
   * 要写一处链接了：选中的字，或者光标处；它们本来就在一处链接里面的，是改那一处。edit：改右键菜单说的那处。
   * 返回对话框里先填的：现在的网址（新写一处的是 null），和现在显示的字（见 wordsIn）；这里不能写是 null。
   */
  startLink(edit: boolean): { href: string | null; text: string | null } | null {
    const { doc, selection } = this.editor.state;
    const link = edit ? this.menuLink : linkAround(selection);
    if (!this.canEdit || (!link && (edit || selection instanceof NodeSelection))) return null;
    // 选中了，里面却什么都没有（比如空文章里全选了）：就是在光标处写
    const nothing = !selection.empty && doc.textBetween(selection.from, selection.to, '', LEAF_PLACEHOLDER) === '';
    const target = link ? TextSelection.create(doc, link.from, link.to) : nothing ? Selection.near(selection.$from) : selection;
    this.linkSpot = target.getBookmark();
    return { href: link?.href ?? null, text: wordsIn(target) };
  }

  /** 填好了，写进去，独立成一步撤销。text：显示的字；null 是那里的字不变。返回写了没有：屏幕上已经换了一篇文章的，不写。 */
  finishLink(href: string, text: string | null): boolean {
    const spot = this.linkSpot;
    this.linkSpot = null;
    if (!this.canEdit || !spot) return false;
    const { view } = this.editor;
    const tr = writeLink(view.state, spot.resolve(view.state.doc), href, text);
    if (tr.docChanged) dispatchStep(view, tr);
    return true;
  }

  /** 用户按住 ⌘ 点了一处链接（由 link.ts 的插件调用）。拿着格式刷的时候，那一下是在刷格式。 */
  linkClicked(href: string): void {
    if (this.brush === null || !this.canEdit) this.onLink(href);
  }

  // ---- 批注（规则见 notes.ts） ----------------------------------------------
  //
  // 批注记在编辑状态里（插件的状态），和正文一起暂存、一起交给主进程；写它、改它都不是修改正文。

  /** 画不画出批注（“只看原文”时不画）。 */
  private notesShown = true;

  showNotes(shown: boolean): void {
    this.notesShown = shown;
    if (!shown) this.finishNote();
    const view = this.editor.view;
    if (notesIn(view.state).shown !== shown) view.dispatch(changeNotes(view.state.tr, { shown }));
  }

  private withNotesShown(state: EditorState): EditorState {
    return notesIn(state).shown === this.notesShown ? state : state.apply(changeNotes(state.tr, { shown: this.notesShown }));
  }

  private get placedNotes(): readonly PlacedNote[] {
    return notesIn(this.editor.state).placed;
  }

  /** 屏幕上这篇文章的批注，存下来该是什么样。 */
  get notes(): Note[] {
    return writtenNotes(this.editor.state, this.writing);
  }

  private setNotes(placed: readonly PlacedNote[], hot: string | null, tr = this.editor.state.tr): void {
    this.editor.view.dispatch(changeNotes(tr, { placed, hot }));
    this.emitNow(); // 输入框这就要出来，接着敲的字才落得进去
  }

  /** 批注没有交成：重新排上队。 */
  private requeueNotes(): void {
    this.pendingNotes = true;
    this.notesSynced = null;
  }

  /** 批注有变化（写了、改了、删了，或者正文的改动让它批的那段话挪了地方）：排上队交给主进程。 */
  private noticeNotes(): void {
    const placed = this.placedNotes;
    if (placed === this.notesSeen) return;
    this.notesSeen = placed;
    if (this.currentId === null || !this.editor.isEditable) return;
    this.pendingNotes = JSON.stringify(this.notes) !== this.notesSynced;
    if (this.pendingNotes) this.scheduleSync();
  }

  /**
   * 新写一条批注：选中了一段话，批的就是这段话；没有选中，批的是整篇。whole：不管选区，批整篇。
   * 返回 false：这篇文章现在不能改。
   */
  annotate(whole = false): boolean {
    if (!this.canEdit) return false;
    this.finishNote();
    const placed = this.newNoteHere(whole);
    const { tr } = this.editor.state;
    if (!tr.selection.empty) {
      // 光标收到选中的那段话（那个物体）后面，不让它还选着：不然写完批注回到正文，不小心按一个键就把它整段换掉了，全选的话就是整篇。
      const $end = tr.doc.resolve(placed.range?.to ?? tr.selection.to);
      const fig = figureOf($end) ?? figureAt(tr.selection);
      tr.setSelection(fig ? Selection.near(tr.doc.resolve(fig.pos + fig.node.nodeSize)) : Selection.near($end, -1));
    }
    this.startNote(placed, tr);
    return true;
  }

  /** 对现在选中的那段话（没有选中，或者 whole，就是整篇）新写的一条，还没有放上去。 */
  private newNoteHere(whole = false): PlacedNote {
    const { doc, selection } = this.editor.state;
    const ends = whole ? [0] : selection.ranges.flatMap((r) => [r.$from.pos, r.$to.pos]); // 选中了表格里的几格时，是一格一段
    return placeNew(doc, Math.min(...ends), Math.max(...ends), this.newNote());
  }

  /** 在 id 那条批的同一段话上（或者同样对整篇）再批一条。 */
  annotateAgain(id: string): void {
    const same = this.placedNotes.find((p) => p.note.id === id);
    if (!this.canEdit || !same) return;
    this.finishNote();
    this.startNote({ ...same, note: { ...this.newNote(), passage: same.note.passage } });
  }

  private newNote(): Note {
    const now = Date.now();
    const id = Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, '0')).join('');
    return { id, text: '', createdAt: now, editedAt: now, passage: null };
  }

  private startNote(placed: PlacedNote, tr?: Transaction): void {
    const { id } = placed.note;
    this.writing = { id, before: null };
    this.setNotes([...this.placedNotes, placed], id, tr);
  }

  /** 接着改 id 那条批注。 */
  editNote(id: string): void {
    const placed = this.placedNotes.find((p) => p.note.id === id);
    if (!this.canEdit || !placed) return;
    this.finishNote();
    this.writing = { id, before: placed.note };
    this.setNotes(this.placedNotes, id);
  }

  /** 正在写的那条批注，输入框里现在是 text。 */
  writeNote(text: string): void {
    const { writing } = this;
    if (!writing || !this.canEdit) return;
    const now = Date.now();
    this.setNotes(
      this.placedNotes.map((p) => {
        if (p.note.id !== writing.id) return p;
        // 改回了原来的样子，就是没有改过。新写的一条，时间从写下第一个字算起。
        if (writing.before?.text === text) return { ...p, note: { ...p.note, text, editedAt: writing.before.editedAt } };
        const createdAt = !writing.before && p.note.text === '' ? now : p.note.createdAt;
        return { ...p, note: { ...p.note, text, createdAt, editedAt: now } };
      }),
      writing.id,
    );
  }

  /**
   * 批注写完了（点了别处，按了 Esc，换了一篇文章）。一个字都没写的新批注不留下。
   * 原来有字、现在删空了的那条先恢复原样，返回它的 id：要不要删掉它，由界面去问。
   * id：只有正在写的还是这一条才算数（离开它的那一下，可能已经开始写另一条了）。
   */
  finishNote(id?: string): string | null {
    const { writing } = this;
    if (!writing || (id !== undefined && id !== writing.id)) return null;
    this.writing = null;
    let emptied: string | null = null;
    const placed = this.placedNotes.flatMap((p) => {
      if (p.note.id !== writing.id) return p;
      const note = writtenNote(p.note, writing);
      if (note && p.note.text.trim() === '') emptied = writing.id;
      return note ? { ...p, note } : [];
    });
    this.setNotes(placed, null);
    return emptied;
  }

  /** 就要保存文件了：正在写的那条，写到现在的会存进去。它从此是一条旧批注，以后再删空了，也得先问过才删。 */
  keepNote(): void {
    const note = this.notes.find((n) => n.id === this.writing?.id);
    if (note) this.writing = { id: note.id, before: note };
  }

  removeNote(id: string): void {
    if (!this.canEdit) return;
    if (this.writing?.id === id) this.writing = null;
    this.setNotes(this.placedNotes.filter((p) => p.note.id !== id), null);
  }

  /** 这条批注现在写着什么；没有这一条是 null。 */
  noteText(id: string): string | null {
    return this.placedNotes.find((p) => p.note.id === id)?.note.text ?? null;
  }

  /** 鼠标指着哪条批注：它批的那段话底色深一点。null：没有指着（正在写的那条照样亮着）。 */
  pointAtNote(id: string | null): void {
    const view = this.editor.view;
    const hot = id ?? this.writing?.id ?? null;
    if (notesIn(view.state).hot !== hot) view.dispatch(changeNotes(view.state.tr, { hot }));
  }

  /** key 这一组批注画在哪个元素里（同一组总是同一个）。 */
  noteElement(key: string): HTMLElement {
    let element = this.noteElements.get(key);
    if (!element) {
      element = document.createElement('div');
      element.className = 'jp-notes';
      element.tabIndex = -1; // 点在批注上，焦点就离开正文：接着敲的字不会落进正文里
      this.noteElements.set(key, element);
    }
    return element;
  }

  private viewNotes(state: EditorState): NotesView {
    const { groups } = notesIn(state);
    const find = getFindState(state);
    const passages = groups.filter((g) => g.kind === 'passage');
    const view: NotesView = {
      groups: groups.map(({ key, kind, at, inside, notes }) => ({
        key,
        kind,
        inside,
        quote: kind === 'gone' || (kind === 'passage' && passages.some((g) => g.at === at && g.key !== key)) ? (notes[0]!.passage?.quote ?? null) : null,
        notes: notes.map(({ id, text, createdAt, editedAt }) => {
          const found = find.matches.filter((m) => m.note?.id === id);
          return { id, text, createdAt, editedAt, found: found.map((m) => m.note!.range), foundActive: found.indexOf(find.matches[find.active]!) };
        }),
      })),
      count: writtenNotes(state, this.writing).length,
      writing: this.editor.isEditable ? (this.writing?.id ?? null) : null,
    };
    const json = JSON.stringify(view);
    if (json !== this.notesView.json) {
      this.notesView = { view, json };
      const keys = new Set(groups.map((g) => g.key));
      for (const key of this.noteElements.keys()) if (!keys.has(key)) this.noteElements.delete(key);
    }
    return this.notesView.view;
  }

  /** 供界面订阅：批注没有变化时是同一个对象，平时打字不会引起重画。 */
  getNotes = (): NotesView => this.snapshot.notes;

  /**
   * 用给定内容整体替换正文，可以连标题一起换（恢复历史版本时使用）。
   * 这是一步普通的编辑，可以撤销：撤销时正文和标题一起回到替换之前。
   * 返回是否可以替换（内容和标题本来就一样时什么都不做，也算可以）。
   */
  replaceContent(doc: DocJson, title?: string): boolean {
    const id = this.currentId;
    if (id === null || !this.canEdit) return false;
    const { node } = buildDoc(this.editor.schema, doc);
    const state = this.editor.state;
    const sameDoc = node.content.eq(state.doc.content);
    const retitle = title !== undefined && title !== this.titleNow;
    // 什么都不会变：不往撤销历史里塞一步“看不出变化”的操作。
    if (sameDoc && !retitle) return true;
    const tr = state.tr;
    if (!sameDoc) tr.replaceWith(0, state.doc.content.size, node.content).scrollIntoView();
    if (retitle) tr.step(new TitleStep(title, this.titleNow)); // 标题由 followTitle 在事务生效时换过去
    this.editor.view.dispatch(closeHistory(tr)); // 独立成一步，撤销一次正好回到恢复之前
    this.closeUndoGroup();
    return true;
  }

  /** 由程序（而不是用户在标题框里打字）改标题：照常同步，并通知界面更新标题框。 */
  private applyTitle(title: string): void {
    this.titleNow = title;
    this.pendingTitle = title;
    this.scheduleSync();
    this.onTitle(title);
  }

  /**
   * 事务里带着“换标题”的步骤（恢复历史版本，或者撤销 / 重做那一步）：把标题换过去。
   * 只在标题仍是那一步换之前的样子时才动——恢复之后用户自己又改过标题的话，撤销正文不去碰他新起的标题。
   */
  private followTitle(tr: Transaction): void {
    if (this.currentId === null) return;
    for (const step of tr.steps) {
      if (step instanceof TitleStep && this.titleNow === step.prev) this.applyTitle(step.title);
    }
  }

  /**
   * 让接下来的编辑另起一步撤销（而不是并入刚才那一步）。
   * 保存之后调用：这样“撤销”不会一下子越过保存点。
   */
  closeUndoGroup(): void {
    const view = this.editor.view;
    view.dispatch(closeHistory(view.state.tr));
  }

  // ---- 物体：图片、表格、聊天记录（规则见 figure.ts） -----------------------

  /** 由应用层注入：粘贴、拖进正文的图片文件交给谁；正文里点了右键之后弹出什么菜单。 */
  connectFigures(onFiles: (files: File[], at?: number) => void, onContextMenu: (spec: ContextMenuSpec) => void): void {
    this.onFiles = onFiles;
    this.onContextMenu = onContextMenu;
  }

  /**
   * 开始往正文里放图片。图片要先交给主进程存好、量出大小，这期间先在 at（省略就是光标处；选中了一个物体就是它后面）
   * 放一个“正在放入图片…”的标记。返回一个号码，放的时候凭它找回位置；这篇文章现在不能改就是 null。
   */
  beginInsert(at?: number): number | null {
    if (!this.canEdit) return null;
    const view = this.editor.view;
    const sel = view.state.selection;
    const pos = Math.max(0, Math.min(at ?? (sel instanceof NodeSelection ? sel.to : sel.from), view.state.doc.content.size));
    const token = ++this.insertSeq;
    this.inserts.set(token, { articleId: this.currentId!, epoch: this.epoch });
    view.dispatch(markPending(view.state.tr, token, pos));
    return token;
  }

  /**
   * 把图片放进去（独立成一步撤销），放在标记现在所在的地方——这期间的编辑会挪动它；标记没了（那里的字被删掉了）就放在光标处。
   * 返回 moved：屏幕上已经换了一篇文章（或者文件换了内容）；readonly：这篇文章现在不能改。这两种都不放。
   */
  finishInsert(token: number, images: readonly { id: string; width: number; height: number }[]): 'done' | 'moved' | 'readonly' {
    const pending = this.inserts.get(token);
    this.inserts.delete(token);
    const view = this.editor.view;
    const at = pendingAt(view.state, token);
    if (at !== null) view.dispatch(unmarkPending(view.state.tr, token));
    if (!pending || pending.epoch !== this.epoch || pending.articleId !== this.currentId) return 'moved';
    if (!this.canEdit) return 'readonly';
    if (!images.length) return 'done';
    const { figure, image, caption } = this.editor.schema.nodes;
    const figures = images.map(({ id, width, height }) => figure!.create(null, [image!.create({ src: id, width, height }), caption!.create()]));
    dispatchStep(view, insertFigures(view.state, figures, at ?? undefined).tr);
    if (!inNativeField()) this.editor.commands.focus(); // 等图片的时候去写标题、写批注了：接着敲的字还要落在那里
    return 'done';
  }

  /** 不放了（用户在对话框里点了取消，或者一张都没放成）：去掉标记。 */
  cancelInsert(token: number): void {
    this.inserts.delete(token);
    const view = this.editor.view;
    if (pendingAt(view.state, token) !== null) view.dispatch(unmarkPending(view.state.tr, token));
  }

  /** 在光标处放一个 rows 行、cols 列的空表格，光标放进第一格。 */
  insertTable(rows: number, cols: number): void {
    this.insertBody(tableFigure(this.editor.schema, rows, cols));
  }

  /** 在光标处放一段空的聊天记录（sides：一句一句各是谁说的），光标放进对方的名字。 */
  insertChat(sides: readonly ChatSide[]): void {
    this.insertBody(chatFigure(this.editor.schema, sides.map((side) => ({ side }))));
  }

  /** 在光标处放一段写好了的聊天记录（从截图里认出来的），光标到最后一条的末尾。 */
  insertDialogue(name: string, lines: readonly ChatLine[]): void {
    this.insertBody(chatFigure(this.editor.schema, lines, name), true);
  }

  /** 在光标处放一条横线（独立成一步撤销），光标到它下面。 */
  insertRule(): void {
    if (!this.canEdit) return;
    const { schema, view, state } = this.editor;
    dispatchStep(view, insertFigures(state, [schema.nodes.horizontalRule!.create()]).tr);
    this.editor.commands.focus();
  }

  /** 在光标处放一个里面要写字的物体（独立成一步撤销），光标放进它里面第一个（atEnd：主体里最后一个）写字的地方。 */
  private insertBody(figure: PMNode, atEnd = false): void {
    if (!this.canEdit) return;
    const { tr, at } = insertFigures(this.editor.state, [figure]);
    const edge = tr.doc.resolve(at + 1 + (atEnd ? figure.firstChild!.nodeSize : 0));
    const spot = Selection.findFrom(edge, atEnd ? -1 : 1, true);
    if (spot) tr.setSelection(spot);
    dispatchStep(this.editor.view, tr);
    this.editor.commands.focus();
  }

  /** 对光标所在的表格做一种操作（独立成一步撤销）。返回做了没有。 */
  tableCommand(op: TableOp): boolean {
    return this.bodyCommand((state) => tableTransaction(state, op));
  }

  /** 对光标所在的聊天记录做一种操作（独立成一步撤销）。返回做了没有。 */
  chatCommand(op: ChatOp): boolean {
    return op === 'editTime' ? this.editChatTime() : this.bodyCommand((state) => chatTransaction(state, op));
  }

  /** 在光标所在的那条消息上面打开输入框，标上日期和时间（见 chat.ts）；日期先填这篇文章写的那天。它自己不是编辑，焦点也归输入框。 */
  private editChatTime(): boolean {
    const entry = this.canEdit ? this.citeLookup(this.currentId!) : null;
    const { view } = this.editor;
    const tr = entry && editTime(view.state, stampDay(entry.inherent));
    if (tr) view.dispatch(tr);
    return !!tr;
  }

  private bodyCommand(step: (state: EditorState) => Transaction | null): boolean {
    const tr = this.canEdit ? step(this.editor.state) : null;
    if (!tr) return false;
    dispatchStep(this.editor.view, tr);
    this.editor.commands.focus();
    return true;
  }

  /** 选中的那张图片（它在文件里的 id）；选中的不是一张图片就是 null。只是看，只读的文章里也可以（另存为）。 */
  selectedImage(): string | null {
    const sel = this.editor.state.selection;
    const body = sel instanceof NodeSelection && sel.node.type.name === 'figure' ? sel.node.firstChild : null;
    return body?.type.name === 'image' ? String(body.attrs.src) : null;
  }

  /**
   * 正文里点了右键。点在图片上：先选中它（菜单里的“图片另存为…”说的就是它）；点在选区外面：光标先挪过去
   * （表格、聊天记录的那些操作说的是光标所在的那一格、那一句）。然后弹出右键菜单，只读的文章里改东西的那几项是灰的。
   */
  private contextMenu(view: EditorView, event: MouseEvent): boolean {
    if (this.currentId === null) return false;
    const { state } = view;
    const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
    if (hit) {
      const picked = pickedAt(state.doc, hit.inside);
      if (picked !== null) view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, picked)));
      else if (!state.selection.ranges.some((r) => hit.pos >= r.$from.pos && hit.pos <= r.$to.pos)) {
        view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(hit.pos))));
      }
    }
    event.preventDefault();
    const sel = view.state.selection;
    const link = (event.target as Element).closest('.jp-link');
    this.onContextMenu({
      cut: this.canEdit && !sel.empty,
      copy: !sel.empty,
      paste: this.canEdit,
      note: this.canEdit ? (this.newNoteHere().range ? 'passage' : 'entry') : null,
      link: this.linkMenu(link && view.posAtDOM(link, 0)),
      image: this.selectedImage() !== null,
      table: this.canEdit ? tableState(view.state) : null,
      chat: this.canEdit ? chatState(view.state) : null,
    });
    return true;
  }

  // ---- 查找 ----------------------------------------------------------------

  find(query: string, options: SearchOptions, activeIndex?: number): void {
    setFind(this.editor.view, query, options, activeIndex);
  }

  findStep(dir: 1 | -1): void {
    stepFind(this.editor.view, dir);
  }

  findClear(selectMatch = false): void {
    if (selectMatch) selectActiveMatch(this.editor.view);
    clearFind(this.editor.view);
  }

  replaceOne(replacement: string): boolean {
    if (!this.canEdit) return false;
    return replaceActive(this.editor.view, replacement);
  }

  replaceEvery(replacement: string): number {
    if (!this.canEdit) return 0;
    return replaceAll(this.editor.view, replacement);
  }

  // ---- 字数统计 ------------------------------------------------------------

  /** 全文和选中部分的细分统计（没有选中文字时 selection 是 null）。打开“字数统计”时才算，平时打字用不着。 */
  textDetail(): { all: TextDetail; selection: TextDetail | null } {
    const { doc, selection } = this.editor.state;
    const lines = (node: PMNode): string[] => docToLines(node.toJSON() as DocJson);
    // 选中了表格里的几个格子：一格一段，拼在一起算
    const picked = selection.empty ? null : describeText(selection.ranges.flatMap((r) => lines(doc.cut(r.$from.pos, r.$to.pos))));
    return { all: describeText(lines(doc)), selection: picked && picked.chars > 0 ? picked : null };
  }

  // ---- 选中的文字 ----------------------------------------------------------

  /** 当前选中的文字（用来预填查找框）。 */
  selectedText(): string {
    const { state } = this.editor;
    const { from, to, empty } = state.selection;
    if (empty) return '';
    const text = state.doc.textBetween(from, to, '\n');
    return text.includes('\n') || text.length > 100 ? '' : text;
  }
}

export const controller = new EditorController();
