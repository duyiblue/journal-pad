/**
 * 批注：回看一篇文章时写下的感想，标着是什么时候写的。
 *
 * 它是解读，不是审阅文件时的修改意见：没有“同意 / 拒绝”，也不改原文。同一段话可以在不同的时候一次次地批，
 * 一条接一条排在那段话下面，新的不盖掉旧的。
 *
 * 规则：
 *   1. 批的是一段话（选中的文字、图片、表格……），或者整篇文章（什么都没选，或者全选了）。
 *      批一段话的，画在那段话下面；批整篇的，画在文末。
 *   2. 批注不在文档里，每条自己记着批的是哪段话。所以它和正文互不相干：正文的修改时间、历史版本、字数、撤销历史里都没有它，
 *      复制正文不会带上它，恢复历史版本也不动它。它有自己的时间、自己的字数，也能搜到。
 *   3. 正文以后改了：那段话还剩下一点，批注就跟着剩下的走。整个没了（删掉了，或者整段换成了别的话），批注就挪到文末，
 *      写明当时批的是哪句；那段话又回到正文里（剪切了再粘贴到别处，恢复了旧版本），批注再跟过去。
 *      别处本来就有一样的话、一样的图片，不会认作是它：宁可留在文末，也不挂到别的话上。
 *      撤销让正文回到先前的样子，批注也回到那时的地方。改正文从来不会弄丢批注。
 *   4. 只读的文章（在回收站里的）只能看批注，不能写。
 *
 * 这里管的是批注跟着正文走、画在哪儿；写、改、删和交给主进程在 EditorController，每一条画成什么样在 components/Notes.tsx。
 */

import { Extension } from '@tiptap/core';
import { isHistoryTransaction, undoDepth } from '@tiptap/pm/history';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { Mapping } from '@tiptap/pm/transform';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { t } from '../../../shared/i18n';
import { isSpace, LEAF_PLACEHOLDER } from '../../../shared/text';
import type { Note, NotePassage } from '../../../shared/types';
import { brief } from './citation';
import { figureOf } from './figure';
import { findAgain, flatten, isAt, passageIn, rangeOf, spanOf, type DocRange, type FlatText, type Span } from './passage';

/** 一截正文：它的文字，和里面的图片、引用各是哪一个（在纯文字里它们都是同样的占位符，光看文字分不出来）。 */
interface Piece {
  readonly text: string;
  readonly leaves: readonly string[];
}

/** 一条批注，以及它批的那段话现在在正文里的哪儿。 */
export interface PlacedNote {
  readonly note: Note;
  /** null：批的是整篇，或者正文里已经没有那段话了。 */
  readonly range: DocRange | null;
  /** 那段话最完整的时候是什么样。一个字一个字地把它删掉之后，要找的、写在文末的都是整句，不是最后剩下的那个字。 */
  readonly whole: Piece;
  /** 那段话是连同哪一截正文一起没的，它是其中第几个到第几个字符：剪切的那一截粘贴回来时，靠它认。还在正文里就是 null。 */
  readonly cut: { readonly piece: Piece; readonly span: Span } | null;
  /** 那段话最后一次在正文里时，从第几个字符开始。 */
  readonly near: number;
}

/**
 * 正文的改动动到了哪条批注批的那段话：动之前正文是什么样，批注各在哪儿。撤销、重做回到这个样子时照着放。
 * depth：那时还能撤销几步。光看正文认不准是哪一次：“甲乙甲乙”剪下前一个、贴到末尾，正文和原来一字不差，批注却在后一个上。
 */
interface Waypoint {
  readonly doc: PMNode;
  readonly placed: readonly PlacedNote[];
  readonly depth: number;
}

/** 批的是同一段话的几条批注，按写的先后排；画在一起。 */
export interface NoteGroup {
  /** 其中头一条的 id。 */
  readonly key: string;
  /** passage：批的是正文里的一段话；entry：批的是整篇；gone：批的那段话在正文里已经找不到了。 */
  readonly kind: 'passage' | 'entry' | 'gone';
  readonly range: DocRange | null;
  /** 画在文档的哪个位置。 */
  readonly at: number;
  /**
   * 夹在正文里，画进编辑器给它留的地方；不然画在编辑器外面，正文之后。批的是最后一段的，看上去一样是在它下面，其实也在外面：
   * 编辑器的末尾要是一块放不了光标的东西，⌘↓、⇧↓ 这些键就走不动、选不对（浏览器自己的动作）。
   */
  readonly inside: boolean;
  readonly notes: readonly Note[];
}

/** 能检索的一条批注（文内查找用）。at：它画在文档的哪个位置。 */
export interface SearchableNote {
  id: string;
  text: string;
  at: number;
}

export interface NotesState {
  readonly placed: readonly PlacedNote[];
  /** 画不画出来；不画就是只看原文。 */
  readonly shown: boolean;
  /** 指着的（正在写的）那条：它批的那段话底色深一点。 */
  readonly hot: string | null;
  readonly groups: readonly NoteGroup[];
  readonly searchable: readonly SearchableNote[];
  readonly deco: DecorationSet;
  readonly waypoints: readonly Waypoint[];
}

type NotesMeta = Partial<Pick<NotesState, 'placed' | 'shown' | 'hot'>>;

const notesKey = new PluginKey<NotesState>('jpNotes');

const EMPTY: NotesState = { placed: [], shown: true, hot: null, groups: [], searchable: [], deco: DecorationSet.empty, waypoints: [] };
/** 最多记这么多处（见 Waypoint）。 */
const WAYPOINT_LIMIT = 300;

export function notesIn(state: EditorState): NotesState {
  return notesKey.getState(state) ?? EMPTY;
}

/** 改批注的一步。它不是修改正文，不进撤销历史。 */
export function changeNotes(tr: Transaction, change: NotesMeta): Transaction {
  return tr.setMeta(notesKey, change).setMeta('addToHistory', false);
}

/** 正在写的那条批注：它的 id，动笔之前的样子（新写的一条是 null）。 */
export interface WritingNote {
  readonly id: string;
  readonly before: Note | null;
}

/**
 * 一条批注该留下的样子：两头的空白不要，一个字都没写的整条不要（null）。
 * 旧的一条改着改着把字删空了，留下的还是它动笔之前的样子：删掉一条批注总要先问过。
 */
export function writtenNote(note: Note, writing: WritingNote | null): Note | null {
  const text = note.text.trim();
  if (text !== '') return text === note.text ? note : { ...note, text };
  const before = writing?.id === note.id ? writing.before : null;
  return before && { ...note, text: before.text, editedAt: before.editedAt };
}

/** 要交给主进程的那份批注。 */
export function writtenNotes(state: EditorState, writing: WritingNote | null): Note[] {
  return notesIn(state).placed.flatMap(({ note }) => writtenNote(note, writing) ?? []);
}

// ---------------------------------------------------------------------------
// 批的是哪段话
// ---------------------------------------------------------------------------

/** 两头的空白不算在一段话里。图片、引用留下的占位符不是空白：它们也可以批。 */
const isGap = (code: number): boolean => code !== LEAF_PLACEHOLDER.charCodeAt(0) && isSpace(code);

/** 纯文字的这一段是一截什么样的正文。 */
function pieceAt(doc: PMNode, flat: FlatText, [start, end]: Span): Piece {
  const text = flat.text.slice(start, end);
  const leaves: string[] = [];
  for (let i = text.indexOf(LEAF_PLACEHOLDER); i !== -1; i = text.indexOf(LEAF_PLACEHOLDER, i + 1)) {
    const node = doc.nodeAt(flat.at[start + i]!);
    leaves.push(node ? `${node.type.name} ${node.attrs.src ?? node.attrs.target}` : '');
  }
  return { text, leaves };
}

/** 图片、引用是不是同样的那几个。 */
const sameLeaves = (a: Piece, b: Piece): boolean => a.leaves.length === b.leaves.length && a.leaves.every((leaf, i) => leaf === b.leaves[i]);

/** 一条批注落在纯文字的这一段上。whole：那段话最完整的时候是什么样。 */
function placeAt(doc: PMNode, flat: FlatText, span: Span, note: Note, whole?: Piece): PlacedNote {
  const old = note.passage;
  const passage: NotePassage = { ...passageIn(flat.text, span), at: span[0] };
  const same = old && old.quote === passage.quote && old.before === passage.before && old.after === passage.after && old.at === passage.at;
  const piece = pieceAt(doc, flat, span);
  return {
    note: same ? note : { ...note, passage },
    range: rangeOf(flat, span),
    whole: whole && whole.text.length > piece.text.length ? whole : piece,
    cut: null,
    near: span[0],
  };
}

/** 不在正文里的：批的是整篇，或者打开文件时那段话就已经没有了（它里面要是有图片，已经不知道是哪张）。 */
const unplaced = (note: Note): PlacedNote => ({ note, range: null, whole: { text: note.passage?.quote ?? '', leaves: [] }, cut: null, near: 0 });

/**
 * 文档里 from 到 to 选中的是哪段话，把 note 放在上面。
 * 里面什么都没有，或者把整篇都选上了：批的是整篇。
 */
export function placeNew(doc: PMNode, from: number, to: number, note: Note): PlacedNote {
  const flat = flatten(doc);
  const span = spanOf(flat, from, to, isGap);
  const all = spanOf(flat, 0, doc.content.size, isGap);
  return !span || (all && span[0] === all[0] && span[1] === all[1]) ? unplaced(note) : placeAt(doc, flat, span, note);
}

/** 主进程交来的批注，在这份正文里各自放好。 */
export function placeNotes(doc: PMNode, notes: readonly Note[]): PlacedNote[] {
  if (!notes.length) return [];
  const flat = flatten(doc);
  return notes.map((note) => {
    const p = note.passage;
    if (!p || p.at === null) return unplaced(note);
    // 平时一找就在：记着的位置和正文总是一起存的。对不上的（比如恢复数据是在另一版文件上写的）才重新去找；
    // 里面有图片的不找：文字里看不出是哪一张
    const known = (): false | null => (p.quote.includes(LEAF_PLACEHOLDER) ? false : null);
    const at = isAt(flat.text, p, p.at) ? p.at : findAgain(flat.text, p, p.at, known);
    return at === null ? unplaced(note) : placeAt(doc, flat, [at, at + p.quote.length], note);
  });
}

// ---------------------------------------------------------------------------
// 正文改了，批注跟过去（规则见文件开头第 3 条）
// ---------------------------------------------------------------------------

/** 正文的一次改动。后面几样要用到才算。 */
interface Change {
  readonly doc: PMNode;
  readonly flat: FlatText;
  /** 第 i 步之前的正文。 */
  readonly before: (i: number) => { doc: PMNode; flat: FlatText };
  /** 从第 from 步起，往正文里放进了哪几截文字。 */
  readonly put: (from: number) => readonly Span[];
  /** 放进来的是粘贴、拖过来的，不是打的字。 */
  readonly moved: boolean;
}

function changeOf(tr: Transaction): Change {
  const { doc, docs, mapping } = tr;
  const flat = flatten(doc);
  const flats = new Map<number, FlatText>();
  const puts = new Map<number, Span[]>();
  return {
    doc,
    flat,
    before(i) {
      const was = docs[i]!;
      if (!flats.has(i)) flats.set(i, flatten(was));
      return { doc: was, flat: flats.get(i)! };
    },
    put(from) {
      let put = puts.get(from);
      if (put) return put;
      puts.set(from, (put = []));
      for (let i = from; i < mapping.maps.length; i++) {
        const rest = mapping.slice(i + 1);
        mapping.maps[i]!.forEach((_from, _to, start, end) => {
          const span = start < end && spanOf(flat, rest.map(start, -1), rest.map(end, 1), isGap);
          if (span) put!.push(span);
        });
      }
      return put;
    },
    moved: ['paste', 'drop'].includes(tr.getMeta('uiEvent') as string),
  };
}

/** 一段话在改动的第 step 步整个没了：那时它在哪儿，连同它一起没的是哪一片（都是那一步之前的位置）。 */
interface Loss {
  step: number;
  passage: DocRange;
  piece: DocRange;
}

/** 一段范围在改动之后还剩哪些；整个没了（连同它所在的一片被删掉，或者换成了别的），是怎么没的。 */
function mapRange({ from, to }: DocRange, mapping: Mapping): DocRange | Loss {
  // 截取出来的 mapping（见 followAll）里还是全部的 maps，只有 from 到 to 之间的算数
  for (let step = mapping.from; step < mapping.to; step++) {
    const map = mapping.maps[step]!;
    const passage = { from, to };
    let piece: DocRange | null = null;
    map.forEach((start, end) => {
      if (start <= from && end >= to) piece = { from: start, to: end };
    });
    from = map.map(from, 1);
    to = map.map(to, -1);
    if (piece || from >= to) return { step, passage, piece: piece ?? passage };
  }
  return { from, to };
}

/** 那段话是连同哪一截一起没的。 */
function cutOf({ step, passage, piece }: Loss, { before }: Change): PlacedNote['cut'] {
  const { doc, flat } = before(step);
  const whole = spanOf(flat, piece.from, piece.to, isGap);
  const part = spanOf(flat, passage.from, passage.to, isGap);
  return whole && part && { piece: pieceAt(doc, flat, whole), span: [part[0] - whole[0], part[1] - whole[0]] };
}

/** 被改短的那段话又补回了最完整的样子（删掉的那几个字又打上了）：还是整段。 */
function restored({ doc, flat }: Change, [start, end]: Span, whole: Piece): Span | null {
  const { length } = whole.text;
  if (length <= end - start) return null;
  for (let i = Math.max(0, end - length); i <= start; i++) {
    if (flat.text.startsWith(whole.text, i) && sameLeaves(pieceAt(doc, flat, [i, i + length]), whole)) return [i, i + length];
  }
  return null;
}

/**
 * 不在正文里的那段话，是不是又回来了。只看这一次（从第 from 步起）放进正文的东西：别处本来就有一模一样的话，那也是另一处，不是它。
 * 撤销时照着记下来的样子放的（见 followAll），那个样子之前的几步放回来的字不算：那时它就不在正文里。
 */
function cameBack({ note, whole, cut, near }: PlacedNote, change: Change, from: number): Span | null {
  const { doc, flat, moved } = change;
  const put = change.put(from);
  // 连同它一起没的那一截，原样粘贴、拖到了这里
  if (cut && moved) {
    for (const span of put) {
      const piece = pieceAt(doc, flat, span);
      if (piece.text === cut.piece.text && sameLeaves(piece, cut.piece)) return [span[0] + cut.span[0], span[0] + cut.span[1]];
    }
  }
  // 混在别的东西里回来的（比如恢复了旧版本）
  const { length } = whole.text;
  const at = findAgain(flat.text, { ...note.passage!, quote: whole.text }, near, (i) => {
    if (!put.some(([start, end]) => start < i + length && end > i)) return false;
    const piece = pieceAt(doc, flat, [i, i + length]);
    if (!sameLeaves(piece, whole)) return false;
    return piece.leaves.some((leaf) => leaf.startsWith('image ')) || null; // 是同一张图片，就是它；光是文字，还要看前后文
  });
  return at === null ? null : [at, at + length];
}

/** 一条批注跟着正文的一次改动走。mapping：从它现在这个地方算起的那些步。 */
function follow(placed: PlacedNote, mapping: Mapping, change: Change): PlacedNote {
  const { note, range, whole } = placed;
  if (!note.passage) return placed;
  const { doc, flat } = change;
  let { cut } = placed;
  if (range) {
    const mapped = mapRange(range, mapping);
    const span = 'step' in mapped ? null : spanOf(flat, mapped.from, mapped.to, isGap);
    if (span) return placeAt(doc, flat, restored(change, span, whole) ?? span, note, whole);
    if ('step' in mapped) cut = cutOf(mapped, change);
  }
  const found = cameBack({ ...placed, cut }, change, mapping.from);
  if (found) return placeAt(doc, flat, found, note, whole);
  if (note.passage.at === null) return placed;
  return { ...placed, note: { ...note, passage: { ...note.passage, quote: whole.text, at: null } }, range: null, cut };
}

/** 正文改了（tr）之后的批注。depth、arrived：改之前、之后还能撤销几步。 */
function followAll(tr: Transaction, { placed, waypoints: all }: NotesState, depth: number, arrived: number): Pick<NotesState, 'placed' | 'waypoints'> {
  const { doc, docs, mapping } = tr;
  const change = changeOf(tr);
  // 撤销、重做：一路上经过的正文里要是有记下来的，从那里接着跟，和当初分毫不差（一步撤销可能合着好几次改动）
  const path = isHistoryTransaction(tr) ? [...docs, doc] : [];
  // 自己动手改的（不是撤销、重做，也不是插件跟在后面补的）：撤销掉的那几步从此重做不回去，那时记下的留着只会认错
  const waypoints = path.length || tr.getMeta('appendedTransaction') ? all : all.filter((w) => w.depth <= depth);
  const last = path.length - 1;
  let back: ReadonlyMap<string, PlacedNote> = new Map();
  let rest: Mapping = mapping;
  for (let i = last; i > 0 && !back.size; i--) {
    // 半路上经过的，都在撤销（重做）的那一步里面
    const when = i === last ? arrived : Math.max(depth, arrived);
    const here = waypoints.findLast((w) => w.depth === when && w.doc.eq(path[i]!));
    if (!here) continue;
    back = new Map(here.placed.map((p) => [p.note.id, p]));
    rest = mapping.slice(i);
  }
  const next = placed.map((p) => {
    const then = back.get(p.note.id);
    // 只照着放地方：批注的文字是撤销管不着的
    return then ? follow({ ...then, note: { ...p.note, passage: then.note.passage } }, rest, change) : follow(p, mapping, change);
  });
  const touched = next.some(({ note: { passage } }, i) => {
    const { note, range } = placed[i]!;
    // 整个没了，或者没了又在别处回来了（拖走、剪切了再粘贴）；剩下一截；原来没有、现在回来了
    return (range ? 'step' in mapRange(range, mapping) : passage?.at !== note.passage?.at) || passage?.quote !== note.passage?.quote;
  });
  return { placed: next, waypoints: touched ? [...waypoints, { doc: tr.before, placed, depth }].slice(-WAYPOINT_LIMIT) : waypoints };
}

// ---------------------------------------------------------------------------
// 画在哪儿
// ---------------------------------------------------------------------------

/** pos 处的字下面能画批注的地方：它所在的那一段后面（列表里的，画在那一项里面）；在图片、表格、聊天记录里的，画在整个物体后面。 */
function below(doc: PMNode, pos: number): number {
  const $pos = doc.resolve(pos);
  if (figureOf($pos)) return $pos.after(1);
  return $pos.depth > 0 ? $pos.after($pos.depth) : pos;
}

function groupNotes(doc: PMNode, placed: readonly PlacedNote[]): NoteGroup[] {
  const groups = new Map<string, NoteGroup & { notes: Note[] }>();
  const end = Selection.atEnd(doc).to;
  for (const { note, range } of placed) {
    const p = note.passage;
    const kind = range ? 'passage' : p ? 'gone' : 'entry';
    const id = range ? `${range.from}-${range.to}` : p ? JSON.stringify([p.quote, p.before, p.after]) : '';
    const group = groups.get(id);
    if (group) group.notes.push(note);
    else {
      const at = range ? below(doc, range.to) : doc.content.size + 1;
      groups.set(id, { key: note.id, kind, range, at, inside: at <= end, notes: [note] });
    }
  }
  const order = { passage: 0, entry: 1, gone: 2 };
  return [...groups.values()]
    .map((g) => {
      const notes = g.notes.sort((a, b) => a.createdAt - b.createdAt);
      return { ...g, key: notes[0]!.id, notes };
    })
    .sort((a, b) => order[a.kind] - order[b.kind] || a.at - b.at || (a.range?.from ?? 0) - (b.range?.from ?? 0) || (a.range?.to ?? 0) - (b.range?.to ?? 0));
}

/** 要不要写明这一组批的是哪句。看得出来的不用（null）：那段话画着线，它下面又只有这一组。 */
export function quoteOf(group: NoteGroup, groups: readonly NoteGroup[]): string | null {
  const alike = groups.some((g) => g !== group && g.kind === 'passage' && g.at === group.at);
  return group.kind === 'gone' || (group.kind === 'passage' && alike) ? (group.notes[0]!.passage?.quote ?? null) : null;
}

/** 一组批注的小标题：批的是什么。quote：要写明的那句。没有什么要写的，是空的。 */
export function noteLabel(kind: NoteGroup['kind'], quote: string | null): string {
  const { note, common } = t();
  if (kind === 'entry') return note.onEntry;
  const line = quote === null ? '' : brief(quote, kind === 'gone' ? 200 : 40);
  if (kind === 'gone') return line ? note.gone(line) : note.goneObject;
  return line && common.quote(line);
}

/** 批注和编辑器之间的那点联系。 */
export interface NotesHost {
  /** key 这一组画在哪个元素里：同一组总是同一个元素，里面的内容由界面画。 */
  element(key: string): HTMLElement;
}

function draw(doc: PMNode, groups: readonly NoteGroup[], hot: string | null, host: NotesHost): DecorationSet {
  const out: Decoration[] = [];
  for (const { key, range, at, inside, notes } of groups) {
    if (!range) continue;
    const mark = { class: notes.some((note) => note.id === hot) ? 'jp-noted jp-noted-hot' : 'jp-noted' };
    out.push(Decoration.inline(range.from, range.to, mark));
    doc.nodesBetween(range.from, range.to, (node, pos) => {
      if (node.type.name === 'image') out.push(Decoration.node(pos, pos + node.nodeSize, mark)); // 图片没有字，标在它自己身上
    });
    // 里面有输入框、按钮，也能选中文字：那里发生的事都不归编辑器管
    if (inside) out.push(Decoration.widget(at, () => host.element(key), { key: `note-${key}`, side: -1, stopEvent: () => true, ignoreSelection: true }));
  }
  return DecorationSet.create(doc, out);
}

function notesPlugin(host: NotesHost): Plugin<NotesState> {
  return new Plugin<NotesState>({
    key: notesKey,
    state: {
      init: () => EMPTY,
      apply(tr, prev, old, next): NotesState {
        const change = tr.getMeta(notesKey) as NotesMeta | undefined;
        const { shown, hot } = { ...prev, ...change };
        let { placed, waypoints } = { ...prev, ...change };
        if (tr.docChanged && placed.length) ({ placed, waypoints } = followAll(tr, { ...prev, placed }, undoDepth(old), undoDepth(next)));
        else if (placed === prev.placed && shown === prev.shown && hot === prev.hot) return prev;
        if (!placed.length) return { ...EMPTY, shown };
        const groups = placed === prev.placed ? prev.groups : groupNotes(next.doc, placed);
        const searchable =
          placed === prev.placed && shown === prev.shown
            ? prev.searchable
            : shown
              ? groups.flatMap(({ notes, at }) => notes.map(({ id, text }) => ({ id, text, at })))
              : [];
        return { placed, shown, hot, groups, searchable, deco: shown ? draw(next.doc, groups, hot, host) : DecorationSet.empty, waypoints };
      },
    },
    props: {
      decorations: (state) => notesIn(state).deco,
    },
  });
}

/**
 * 正文编辑器里的批注。它要排在文内查找（find.ts）后面、撤销历史前面写：后写的插件先算好自己的状态，
 * 查找要用到这里的批注，这里要用到撤销历史。
 */
export function Notes(host: NotesHost): Extension {
  return Extension.create({
    name: 'jpNotes',
    addProseMirrorPlugins() {
      return [notesPlugin(host)];
    },
  });
}
