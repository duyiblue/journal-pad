/**
 * 编辑器的文档模型（schema）与行为。
 *
 * 节点：段落、项目符号列表、编号列表、列表项、硬换行、文本、引用（指向另一篇文章的行内节点，见 citation.ts），
 * 物体（图片、表格、聊天记录，独占一行，自带题注，见 figure.ts），以及横线（见 rule.ts）。
 * 标记：加粗、斜体、下划线、删除线、textStyle（字体、字号）、textColor 和 highlight（字的颜色、底色，见 color.ts），
 * 以及链接（它是内容，不是格式，见 link.ts）。段落可设对齐方式，物体也可以（左、中、右）。
 * 新加的格式要不要跟着格式刷走，见 painter.ts（标记自动跟着走；段落上的属性要在那里写明）。
 *
 * 选中了表格里的几个格子时，选区是一格一段（selection.ranges）：改格式、改对齐都要逐段做，不能只看 from、to。
 */

import { commands as builtin, Extension, getMarkType, type Extensions } from '@tiptap/core';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import { Placeholder, UndoRedo } from '@tiptap/extensions';
import { isHistoryTransaction } from '@tiptap/pm/history';
import { Fragment, Slice, type Mark, type Node as PMNode, type ResolvedPos, type TagParseRule } from '@tiptap/pm/model';
import { AllSelection, NodeSelection, Plugin, PluginKey, Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { Mapping } from '@tiptap/pm/transform';
import StarterKit from '@tiptap/starter-kit';
import { t } from '../../../shared/i18n';
import { ALIGNS, DEFAULT_ALIGN, isAlign, type Align } from '../../../shared/text';
import { selectedBlocks } from './blocks';
import { Chat, ChatMessage, ChatName } from './chat';
import { Citation, type CiteHost } from './citation';
import { Highlight, TextColor } from './color';
import { alignedFigure, Caption, Doc, Figure, figureOf, fitPasted, standsAlone, touchesFigure } from './figure';
import { findPlugin } from './find';
import { ImageNode, type ImageHost } from './image';
import { Link, type LinkHost } from './link';
import { Notes, type NotesHost } from './notes';
import { painterPlugin, type PainterHost } from './painter';
import { alignAt, Paste, type PasteHost } from './paste';
import { HorizontalRule } from './rule';
import { Table, TableCell, TableHeader, TableRoles, TableRow } from './table';

/** 撤销历史的深度：尽可能多地保留每一步。 */
export const UNDO_DEPTH = 20000;

// ---------------------------------------------------------------------------
// 字体、字号（标记 textStyle）
// ---------------------------------------------------------------------------

/** 字号，单位是磅。 */
export function normalizePt(pt: number): number | null {
  if (!Number.isFinite(pt)) return null;
  const rounded = Math.round(pt * 2) / 2;
  return rounded >= 5 && rounded <= 144 ? rounded : null;
}

/** 解析粘贴进来的 font-size。只接受绝对长度（pt / px），相对单位一律忽略。 */
export function parseFontSizePt(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^\s*([0-9]*\.?[0-9]+)\s*(pt|px)\s*$/i.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  return normalizePt(m[2]!.toLowerCase() === 'px' ? n * 0.75 : n);
}

/** 只允许字体名里出现的字符，避免把别的 CSS 夹带进行内样式。 */
export function sanitizeFontFamily(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (!v || v.length > 300) return null;
  return /^[\p{L}\p{N}\s,'"._-]+$/u.test(v) ? v : null;
}

/**
 * 文字上的字体和字号。两项都没有值的 textStyle 不该存在：屏幕上看不出来，却让看上去一样的文字在文档里不一样。
 * 它只可能从两处来，两处都堵上了：粘贴进来的内容（见下面的 parseHTML），和把字体、字号改回默认（见 setFont）。
 */
const FontStyle = TextStyle.extend({
  addAttributes() {
    return {
      fontFamily: {
        default: null,
        parseHTML: (element: HTMLElement) => sanitizeFontFamily(element.style.fontFamily),
        renderHTML: (attributes: Record<string, unknown>) => {
          const family = typeof attributes.fontFamily === 'string' ? sanitizeFontFamily(attributes.fontFamily) : null;
          return family === null ? {} : { style: `font-family: ${family}` };
        },
      },
      fontSize: {
        default: null,
        parseHTML: (element: HTMLElement) => parseFontSizePt(element.style.fontSize),
        renderHTML: (attributes: Record<string, unknown>) => {
          const pt = typeof attributes.fontSize === 'number' ? normalizePt(attributes.fontSize) : null;
          return pt === null ? {} : { style: `font-size: ${pt}pt` };
        },
      },
    };
  },
  parseHTML() {
    // TipTap 自带的规则认所有带 style 的 <span>（并把外层 span 的样式并到里层）。这里多一个条件：要真的带着字体或字号——
    // 只有别的样式的 <span>（从网页、Word 粘贴来的常常是）不算。以后 textStyle 上多了别的项，这里要一起认。
    const hasFont = ({ style }: HTMLElement): boolean => parseFontSizePt(style.fontSize) !== null || sanitizeFontFamily(style.fontFamily) !== null;
    return (this.parent?.() ?? []).map((rule) => {
      const span = rule as TagParseRule;
      return { ...span, getAttrs: (element: HTMLElement) => (hasFont(element) ? (span.getAttrs?.(element) ?? null) : false) };
    });
  },
});

/**
 * 改字体或字号（value 为 null 是改回默认），另一项不动。改完两项都没有值的，标记整个去掉。
 * 有选区：改选中的每一截文字。没有选区：改的是“接下来在这里输入的文字”用什么格式（工具栏上显示的就是它），文档不动。
 *
 * 不用 TipTap 的 setMark：没有选区时，它在待用的格式里找不到 textStyle 就去看光标旁边的文字——刚改回默认的字号，
 * 再选一个字体，又被旁边的字带了回来；有选区时改回默认，它是先给每一截文字加上一个什么都没设的标记、再另外清一遍。
 */
export function setFont(tr: Transaction, name: 'fontFamily' | 'fontSize', value: string | number | null): boolean {
  const type = tr.doc.type.schema.marks.textStyle!;
  /** 这组标记改完之后该带的 textStyle；null 是不该带。 */
  const restyled = (marks: readonly Mark[]): Mark | null => {
    const mark = type.create({ ...type.isInSet(marks)?.attrs, [name]: value });
    return Object.values(mark.attrs).some((v) => v !== null) ? mark : null;
  };
  const { empty, $from, ranges } = tr.selection;
  if (empty) {
    const pending = tr.storedMarks ?? $from.marks();
    const mark = restyled(pending);
    tr.ensureMarks(mark ? mark.addToSet(pending) : type.removeFromSet(pending));
    return true;
  }
  // 改标记不会挪动位置，所以可以一边看一边改；本来就是这样的那一截，不会留下步骤。
  for (const { $from: rf, $to: rt } of ranges) {
    const from = rf.pos;
    const to = rt.pos;
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isInline) return true;
      const mark = restyled(node.marks);
      const start = Math.max(pos, from);
      const end = Math.min(pos + node.nodeSize, to);
      if (mark) tr.addMark(start, end, mark);
      else tr.removeMark(start, end, type);
      return false;
    });
  }
  return true;
}

/**
 * 没有选区时取消一个标记（比如光标在加粗的字中间，再点一下加粗）：只是把它从“接下来输入用的格式”里拿掉，文档不动。
 * TipTap 自带的 unsetMark 这时还会对光标所在的那一点做一次“移除”，往事务里放进一个什么都不改的步骤：
 * 别的待用格式（刚点的斜体、刚选的字号）因此被清掉，撤销历史里也多出空的一步。
 * 工具栏、菜单、快捷键（⌘B 等）开关标记，最后走的都是这个命令；排在 TipTap 自带的扩展后面，同名的命令以这里的为准。
 */
const CursorMarks = Extension.create({
  name: 'jpCursorMarks',
  addCommands() {
    return {
      unsetMark: (typeOrName, options) => (props) => {
        const { tr, state, dispatch } = props;
        if (!tr.selection.empty || options?.extendEmptyMarkRange) return builtin.unsetMark(typeOrName, options)(props);
        if (dispatch) tr.removeStoredMark(getMarkType(typeOrName, state.schema));
        return true;
      },
    };
  },
});

/**
 * 物体（和横线）放不进列表，列表也放不进物体：选区碰到它们时，列表的开关什么都不做。TipTap 不知道这一点，不拦的话，
 * toggleList 发现包不成列表，会先把选中的每一块还原成最普通的样子再试一次——列表照样没有，段落的对齐、
 * 聊天记录里每一句是谁说的，却都被它还原掉了。
 */
const ListsBesideFigures = Extension.create({
  name: 'jpListsBesideFigures',
  addCommands() {
    return {
      toggleList: (...args) => (props) => !touchesFigure(props.tr.selection) && builtin.toggleList(...args)(props),
    };
  },
});

/**
 * 选中全部文字再删除，不留下一个空的项目符号：这是 TipTap 的一个插件（clearDocument）做的，它把剩下的那一段还原成最普通的样子。
 * 可它看的只是“改动之前选中了全部文字，改动之后一个字都没有”，不看是不是删除。有两种要叫它别管（preventClearDocument 是它认的记号）：
 *   - 改完还选中着的，是在改格式。几个空段落选中了居中、变成列表，它会当场改回去；而且它清掉对齐方式，alignPlugin 补上，
 *     它又清掉……没完没了，页面就卡死了。
 *   - 撤销、重做：回到的本来就是当时的样子。它在后面再改一下，撤销历史并不知道，接着撤销时位置对不上，就会出错。
 */
const ClearOnDelete = Extension.create({
  name: 'jpClearOnDelete',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('jpClearOnDelete'),
        // 每个事务生效之前都先经过这里：只做记号，一个都不拦
        filterTransaction(tr) {
          if (!tr.selection.empty || isHistoryTransaction(tr)) tr.setMeta('preventClearDocument', true);
          return true;
        },
      }),
    ];
  },
});

/**
 * 选中的字跨了几段时按回车：选中的去掉，前后剩下的各归各的，还是原来那一段、那一项（第几级、怎么对齐都不变），光标在后一段的开头。
 * 聊天记录里选中两个人各说的一截，也是这样（见 chat.ts）。
 *   - 后面没有剩下的（一直选到了一段的末尾；列表里是连同下级都选完了）：在前面剩下的字后面另起一段（一项）。
 *     列表里前面也没有剩下的，就是整项整项选中的：只留空着的一项。
 *   - 只选到后一段开头的（⇧↓ 选中一行就是这样）：那一段整个都是剩下的。
 *   - 上一级去掉了，下级还有剩下的：用空着的一项顶着，和往列表中间放物体时一样（见 figure.ts 的 insertFigures）。
 * 全部选中了再按回车：和删除一样，剩一个空行。
 *
 * TipTap 的 splitBlock 是先删除，再从选区开头的地方分成两段。在列表里，这样分开的只是那一项里的段落，后半截没有自己的圆点；
 * 整项选中的，删除时连段落、列表项一起拿掉了，那个地方已经不在文字里，分不开，或者抛错；⌘A 选中的是整个文档，也分不开。
 */
const EnterOverBlocks = Extension.create({
  name: 'jpEnterOverBlocks',
  addKeyboardShortcuts() {
    return {
      Enter: () => {
        // 全选，选中的是整个文档；从头拖到尾，选中的是从第一个字到最后一个字。
        // 第一个字在物体里的不算：比如正文开头是图片，从题注选起，图片并没有选中
        const { doc, selection } = this.editor.state;
        const { $from, from, to, empty } = selection;
        const all = !empty && !figureOf($from) && from <= Selection.atStart(doc).from && to >= Selection.atEnd(doc).to;
        return all && this.editor.chain().selectAll().deleteSelection().run();
      },
    };
  },
  addCommands() {
    return {
      splitBlock: (options) => (props) => {
        const { tr, dispatch } = props;
        const { selection } = tr;
        const { $from, $to } = selection;
        if (!(selection instanceof TextSelection) || $from.sameParent($to)) return builtin.splitBlock(options)(props);
        if (!dispatch) return true;
        const inList = $from.node(-1).type.name === 'listItem';
        const depth = $from.sharedDepth($to.pos) + 1; // 两头从第几层起不在一起
        if (!figureOf($from) && $to.parentOffset > 0 && $to.end(depth) - $to.pos === $to.depth - depth) {
          // 后面没有剩下的（前面在物体里的不走这里：题注、名字里另起不了一段）
          tr.delete($from.pos, $to.pos);
          if ($from.parentOffset > 0 || !inList) tr.split($from.pos, inList ? 2 : 1);
        } else {
          const start = $to.start();
          const end = $to.index(-1) ? $to.before() : $to.before(-1); // 一项的第一段，连同它的圆点一起留下
          tr.delete(start, $to.pos).setSelection(TextSelection.create(tr.doc, start));
          // 同一种列表的，后面的接到前面；别的两头各删各的，一起删会并成一个：编号的列表成了圆点的，两段聊天成了一段
          if (inList && $from.node(1).type === $to.node(1).type) tr.delete($from.pos, end);
          else tr.delete($from.after(depth), end).delete($from.pos, $from.end(depth));
        }
        if ($to.parentOffset > 0) tr.ensureMarks($from.marks()); // 接着打的字，格式跟选区开头那里的一样
        tr.scrollIntoView();
        return true;
      },
    };
  },
});

/**
 * 有些输入不经过编辑器的按键处理，是浏览器自己改的页面：表情面板、听写、系统的“写作工具”、⌃K、把字拖出去。只准它在一段文字里面改。
 * 要改的范围跨出了这一段的，拦下来由编辑器做：浏览器不懂表格、聊天记录的结构，会把它们拆开，甚至改出打不开的正文。
 * 组字的不拦：选中的跨了几段时，编辑器在组字开始之前已经先去掉了。
 */
const NativeEdits = Extension.create({
  name: 'jpNativeEdits',
  addProseMirrorPlugins() {
    /** 就当按了这个键（TipTap 的 keyboardShortcut 不行：分几步做的，它只照头一步的正文算，会多删）。 */
    const press = (view: EditorView, key: string) => view.someProp('handleKeyDown', (handle) => handle(view, new KeyboardEvent('keydown', { key })));
    return [
      new Plugin({
        key: new PluginKey('jpNativeEdits'),
        props: {
          handleDOMEvents: {
            beforeinput(view, event) {
              const { inputType, data, dataTransfer, isComposing } = event;
              if (inputType === 'deleteByDrag') {
                event.preventDefault(); // 拖到标题框、搜索框里的是一份拷贝，正文里的留着。在正文里面拖，是编辑器自己挪的，不走这里
                return true;
              }
              if (isComposing || !view.editable) return false;
              const ends = event.getTargetRanges().flatMap((r) => [view.posAtDOM(r.startContainer, r.startOffset), view.posAtDOM(r.endContainer, r.endOffset)]);
              if (!ends.length || Math.min(...ends) < 0) return false;
              const { doc, selection } = view.state;
              const { isCollapsed } = getSelection()!;
              // 选中着一截的，是编辑器的选区；不然看浏览器说的范围：刚按过方向键的，编辑器记着的光标要慢一拍才跟上
              const known = !isCollapsed && !selection.empty;
              const [$from, $to] = known ? [selection.$from, selection.$to] : [doc.resolve(Math.min(...ends)), doc.resolve(Math.max(...ends))];
              if ($from.parent.inlineContent && $from.sameParent($to)) return false;
              event.preventDefault();
              if (!isCollapsed && !known) view.dispatch(view.state.tr.setSelection(TextSelection.between($from, $to)));
              const { tr } = view.state;
              const text = data ?? dataTransfer?.getData('text/plain');
              if (text) text.includes('\n') ? view.pasteText(text) : view.dispatch(tr.insertText(text).scrollIntoView());
              else if (inputType.startsWith('insert')) press(view, 'Enter');
              else if (isCollapsed) press(view, inputType.endsWith('Backward') ? 'Backspace' : 'Delete');
              else view.dispatch(tr.deleteSelection().scrollIntoView());
              return true;
            },
          },
        },
      }),
    ];
  },
});

/**
 * 全选之后用输入法打字，正文里又有物体的：先由编辑器都去掉，留下第一段字空着的那一行（只有物体的，就是一个空行），再在那里开始组字，
 * 打的字和那一段的开头一个格式。没有物体的不用管：浏览器自己拿打的字去换选中的，也是这样。
 * 有物体它就换不好：物体还在，字加到了旁边，或者拼音也留在正文里。
 * 只选中一条横线（rule.ts）的，它也换不好，拼音会漏到上一段里：先换成一个空行，字打在那里。
 */
const ComposeOverAll = Extension.create({
  name: 'jpComposeOverAll',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('jpComposeOverAll'),
        props: {
          handleDOMEvents: {
            compositionstart(view) {
              const { schema, selection, tr } = view.state;
              if (selection instanceof NodeSelection && selection.node.type === schema.nodes.horizontalRule) {
                tr.replaceWith(selection.from, selection.to, schema.nodes.paragraph!.create());
                view.dispatch(tr.setSelection(TextSelection.create(tr.doc, selection.from + 1)));
              }
              // 选中的跨了几段：只去掉选中的字，开头那一段（那一项）留在原处，和按字母键一样。编辑器自己会连整个列表一起删掉，字就打到下面的东西里去了
              if (selection instanceof TextSelection && !selection.$from.sameParent(selection.$to) && !getSelection()!.isCollapsed) {
                view.dispatch(tr.delete(selection.from, selection.to));
              }
              if (!(selection instanceof AllSelection) || !touchesFigure(selection)) return false;
              while (standsAlone(tr.doc.firstChild!)) tr.delete(0, tr.doc.firstChild!.nodeSize);
              const { $from } = Selection.atStart(tr.doc);
              tr.delete($from.pos, tr.doc.content.size);
              tr.setSelection(Selection.atStart(tr.doc)).ensureMarks($from.marks());
              view.dispatch(tr);
              return false;
            },
          },
        },
      }),
    ];
  },
});

/**
 * 按在选中的字上马上拖，是从按下的地方重新选，选到松开的地方；停一下再拖，才是把选中的字拖走（由浏览器分辨，拖走时它发 dragstart）。
 * 编辑器按下时先当成要拖走。拖开了发现不是，它却没有记着是从哪儿按下的，只在鼠标底下放一个光标。这里跟在它后面，从按下的地方选到那里。
 */
const DragFromSelected = Extension.create({
  name: 'jpDragFromSelected',
  addProseMirrorPlugins() {
    /** 按下之后一直跟着鼠标，到松开、拖走为止。 */
    let following: AbortController | null = null;
    return [
      new Plugin({
        key: new PluginKey('jpDragFromSelected'),
        props: {
          handleDOMEvents: {
            mousedown(view, event) {
              following?.abort();
              const { doc, selection } = view.state;
              // 选中的是物体（按在图片上，也已经选中了它）：拖的总是它，不会是重新选
              if (selection.empty || selection instanceof NodeSelection || event.shiftKey || event.button !== 0) return;
              const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
              if (!at) return;
              const $from = doc.resolve(at.pos);
              let settled = false;
              const follow = ({ buttons }: MouseEvent): void => {
                if (!buttons) following?.abort(); // 松开了；在窗口外面松的，鼠标回来时才知道
                const { tr } = view.state;
                const { empty, $head } = tr.selection;
                if (!empty || $head.pos === $from.pos || $head.doc !== doc) return;
                // 头一次先不动：浏览器这时才决定拖不拖。马上选过去的话，停过一下再猛地甩开的，它会把刚选上的几个字拖走
                if (settled) view.dispatch(tr.setSelection(TextSelection.between($from, $head)));
                settled = true;
              };
              const { signal } = (following = new AbortController());
              // 等在 window 上：编辑器自己等在 document 上，轮到这里时它已经放好了光标
              for (const type of ['mousemove', 'mouseup'] as const) window.addEventListener(type, follow, { signal });
            },
            dragstart: () => following?.abort(),
          },
        },
      }),
    ];
  },
});

/**
 * 只读的正文（回收站里的、历史版本的预览）里用鼠标选字，选中的也标在屏幕上。按着左键选字，是编辑器自己管的，它不让浏览器去选；
 * 可只读的正文拿不到焦点，页面的选区又不在正文里，它就不往页面上标。所以按下以后把页面的选区放进来，再叫它标一次
 * （只读时，focus 只做这一件事）；接着往下拖，它自己会标。
 * 要等它处理完按下的这一下：是不是按在选中的字上、要把它们拖走，它是看页面的选区认的。
 */
const SelectReadOnly = Extension.create({
  name: 'jpSelectReadOnly',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('jpSelectReadOnly'),
        props: {
          handleDOMEvents: {
            mousedown(view, { button }) {
              if (view.editable || button !== 0) return;
              queueMicrotask(() => {
                getSelection()!.collapse(view.dom);
                view.focus();
              });
            },
          },
        },
      }),
    ];
  },
});

/**
 * 选中的两头都是图片时（⌘A 选中头尾都是照片的文章），浏览器说不出选中的在页面上的哪里，把复制、剪切、粘贴都发给了 <body>：
 * 编辑器收不到，什么都不会发生。转交给它。
 */
const ClipboardFromBody = Extension.create({
  name: 'jpClipboardFromBody',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('jpClipboardFromBody'),
        view(view) {
          const off = new AbortController();
          const pass = (event: ClipboardEvent): void => {
            // 只读的正文拿不到焦点，看页面的选区在不在它里面
            if (event.target !== document.body || !(view.editable ? view.hasFocus() : view.dom.contains(getSelection()!.anchorNode))) return;
            const { type, clipboardData } = event;
            if (!view.dom.dispatchEvent(new ClipboardEvent(type, { clipboardData, cancelable: true }))) event.preventDefault();
          };
          for (const type of ['copy', 'cut', 'paste'] as const) document.addEventListener(type, pass, { signal: off.signal });
          return { destroy: () => off.abort() };
        },
      }),
    ];
  },
});

// ---------------------------------------------------------------------------
// 对齐
// ---------------------------------------------------------------------------

/**
 * 段落刚生成、还没定下对齐方式时的临时值（编辑器里段落对齐方式的“缺省值”）：跟它前面那一段一样。
 * 只在一次编辑的处理过程中短暂出现，落定之前就换成四种对齐方式之一（见 alignPlugin），不会留在文档里。
 * 按回车另起一段时用不上它：TipTap 的 splitBlock 会把上一段的对齐方式带过去（属性默认 keepOnSplit）。
 */
const FOLLOW = 'follow';

/** 把还没定下对齐方式的段落（列表里的也算）都设成 align。 */
function settleAlign(content: Fragment, align: Align): Fragment {
  const out: PMNode[] = [];
  content.forEach((node) => {
    if (node.type.name === 'paragraph') {
      out.push(isAlign(node.attrs.textAlign) ? node : node.type.create({ ...node.attrs, textAlign: align }, node.content, node.marks));
    } else {
      out.push(node.isTextblock || node.isLeaf ? node : node.copy(settleAlign(node.content, align)));
    }
  });
  return Fragment.from(out);
}

/** 片段里的第一段（列表里的也算）。 */
function firstParagraph(content: Fragment): PMNode | null {
  let node = content.firstChild;
  while (node && node.type.name !== 'paragraph') node = node.firstChild;
  return node;
}

/**
 * 让每一段都落定为四种对齐方式之一。
 * - 带着格式粘贴、拖放进来的段落（粘贴成纯文本的，见 paste.ts）：自己写了对齐方式的（比如从这个软件里复制的、网页上居中的）保持原样；
 *   没写的（纯文本、大多数网页和别的程序的内容）跟粘贴处那一段一样。不这样的话，往左对齐的段落中间粘贴几行文字，
 *   新出来的几段会变成别的对齐方式，原来那段光标后面的半截也跟着变（它并进了粘贴内容的最后一段）。
 *   在内容放进文档之前就改好（transformPasted），粘贴多少段都还是一步，撤销一次就回去。
 * - 粘到一个空段落里：粘进来的第一段会并进这个空段落，编辑器默认留下的是空段落的对齐方式；这里改成第一段自己的。
 *   比如把两端对齐的几段粘到一个左对齐的空行上，粘完还是两端对齐。
 * - 其余偶尔由编辑命令生成的段落（比如某些情况下转换列表时）：跟它前面那一段一样；文档开头没有前一段时，用默认对齐状态。
 */
function alignPlugin(): Plugin {
  /** 拖放时鼠标所在的位置，只在处理这一次拖放的过程中有效：放下的地方才是“粘贴处”，而不是当前的选区。 */
  let dropAt: number | null = null;
  /** 这次粘贴是粘到一个空段落里：这个段落（粘贴前的位置）最后该用的对齐方式。同样只在这一次粘贴的处理过程中有效。 */
  let intoEmpty: { at: number; align: Align } | null = null;

  return new Plugin({
    key: new PluginKey('jpAlign'),
    props: {
      handleDOMEvents: {
        // 在 ProseMirror 自己处理拖放（其间会调用下面的 transformPasted）之前，先记下放在哪儿。
        drop(view, event) {
          dropAt = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ?? null;
          queueMicrotask(() => {
            dropAt = null;
          });
          return false;
        },
      },
      transformPasted(pasted, view) {
        const { doc, selection } = view.state;
        const pos = dropAt ?? selection.from;
        const $pos = doc.resolve(pos);
        const slice = fitPasted(pasted, $pos); // 物体里外能放的东西不一样
        const content = settleAlign(slice.content, alignAt(doc, pos));
        const first = slice.openStart > 0 ? firstParagraph(content) : null;
        const empty = $pos.parent.type.name === 'paragraph' && $pos.parent.content.size === 0 && (dropAt !== null || selection.empty);
        intoEmpty = first && empty && isAlign(first.attrs.textAlign) ? { at: $pos.before(), align: first.attrs.textAlign } : null;
        if (intoEmpty) {
          queueMicrotask(() => {
            intoEmpty = null;
          });
        }
        return new Slice(content, slice.openStart, slice.openEnd);
      },
    },
    appendTransaction(transactions, _oldState, state) {
      if (!transactions.some((t) => t.docChanged)) return null;
      const tr = state.tr;
      const pasted = transactions.some((t) => t.getMeta('uiEvent') === 'paste' || t.getMeta('uiEvent') === 'drop');
      if (intoEmpty && pasted) {
        const mapping = new Mapping();
        for (const t of transactions) mapping.appendMapping(t.mapping);
        const at = mapping.map(intoEmpty.at, -1);
        const node = state.doc.nodeAt(at);
        if (node?.type.name === 'paragraph' && node.attrs.textAlign !== intoEmpty.align) tr.setNodeAttribute(at, 'textAlign', intoEmpty.align);
        intoEmpty = null;
      }
      // 整篇从头看一遍（只看到段落这一层）：还没定下对齐方式的，跟它前面那一段一样；文档开头没有前一段，用默认对齐状态。
      // 改对齐方式不会挪动位置，所以可以一边看一边改。
      let prev: Align = DEFAULT_ALIGN;
      tr.doc.descendants((node, pos) => {
        if (node.type.name !== 'paragraph') return true;
        if (isAlign(node.attrs.textAlign)) prev = node.attrs.textAlign;
        else tr.setNodeAttribute(pos, 'textAlign', prev);
        return false;
      });
      return tr.docChanged ? tr : null;
    },
  });
}

/**
 * 对齐按钮管的是哪些段落、哪些物体（选中了一个物体、光标在它里面的情形另算，见 alignedFigure）：
 * 选中了字的那几段——没有选区就是光标所在的那一段；选区的一头伸进了某一段、却一个字都没选中它的，那一段不算（见 blocks.ts，格式刷也是这样认的）。
 * 再加上选区整个盖住的物体（比如全选之后）。
 * 选中的只是两段之间的那一下换行、一个字都没有时，算换行前面那一段：按了按钮总得有个着落。
 */
export function alignTargets(selection: Selection): { node: PMNode; pos: number }[] {
  const { $from, ranges } = selection;
  const targets: { node: PMNode; pos: number }[] = selectedBlocks(selection).filter(({ node }) => node.type.name === 'paragraph');
  for (const range of ranges) {
    const { pos: from } = range.$from;
    const { pos: to } = range.$to;
    $from.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'figure' && pos >= from && pos + node.nodeSize <= to) targets.push({ node, pos });
      return !node.isTextblock;
    });
  }
  if (!targets.length && $from.parent.type.name === 'paragraph') targets.push({ node: $from.parent, pos: $from.before() });
  return targets;
}

const AlignExtension = TextAlign.extend({
  addCommands() {
    return {
      ...this.parent?.(),
      /**
       * 把选中的每一段（没有选区就是光标所在的那一段，见 alignTargets）设成这种对齐方式。本来就是的不动：什么都没变时，不留下撤销的一步。
       * 物体：选中了它、或者光标在它里面（表格的格子除外，见 alignedFigure），改的是这个物体的对齐（题注跟着它）；
       * 选区整个盖住的物体（比如全选之后）也跟着改。“两端对齐”对物体没有意义，物体不动。
       * 改段落会让 ProseMirror 丢掉“接下来要输入的文字用什么格式”（比如在空行上刚点了斜体、选了字号，还没开始打字）。
       * Word 不会丢，这里也把它带过去。
       */
      setTextAlign:
        (align) =>
        ({ tr, dispatch }) => {
          if (!isAlign(align)) return false;
          if (!dispatch) return true;
          const pending = tr.storedMarks;
          const setFigure = (pos: number, node: PMNode): void => {
            if (align !== 'justify' && node.attrs.align !== align) tr.setNodeAttribute(pos, 'align', align);
          };
          const fig = alignedFigure(tr.selection);
          if (fig) setFigure(fig.pos, fig.node);
          else {
            // 改对齐不会挪动位置，所以可以先找齐、再逐个改。
            for (const { node, pos } of alignTargets(tr.selection)) {
              if (node.type.name === 'figure') setFigure(pos, node);
              else if (node.attrs.textAlign !== align) tr.setNodeAttribute(pos, 'textAlign', align);
            }
          }
          if (pending) tr.ensureMarks(pending);
          return true;
        },
    };
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), alignPlugin()];
  },
});

// ---------------------------------------------------------------------------
// 键盘
// ---------------------------------------------------------------------------

/** 这个位置在不在列表里（第几级都算）。 */
function inList($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === 'listItem') return true;
  return false;
}

const ExtraKeys = Extension.create({
  name: 'jpExtraKeys',
  // 比列表的按键处理优先级低：列表里的 Tab 先由列表处理（缩进/取消缩进）。
  priority: 50,
  addKeyboardShortcuts() {
    return {
      // 在 macOS 上除了 ⌘Z / ⇧⌘Z，也支持 Ctrl-Z / Ctrl-Y。
      'Ctrl-z': () => this.editor.commands.undo(),
      'Ctrl-y': () => this.editor.commands.redo(),
      'Ctrl-Shift-z': () => this.editor.commands.redo(),
      'Mod-y': () => this.editor.commands.redo(),
      // 列表之外，Tab 插入一个制表符，而不是把焦点移出编辑区。
      // 选区有一头在列表里的，Tab 只管缩进：列表缩进不了（第一项、选区伸出了列表、选中的几项不同级），就什么都不做。
      // 轮到这里打制表符的话，它会把选中的字顶替掉。选中了一张图片、一条横线的也一样，不打。
      Tab: () => {
        const { selection } = this.editor.state;
        const { $from, $to } = selection;
        return selection instanceof NodeSelection || inList($from) || inList($to) || this.editor.commands.insertContent({ type: 'text', text: '\t' });
      },
      'Shift-Tab': () => true,
    };
  },
});

const Find = Extension.create({
  name: 'jpFind',
  addProseMirrorPlugins() {
    return [findPlugin()];
  },
});

/** 格式刷在正文里的鼠标手势（见 painter.ts）。 */
function Painter(host: PainterHost): Extension {
  return Extension.create({
    name: 'jpPainter',
    addProseMirrorPlugins() {
      return [painterPlugin(host)];
    },
  });
}

/**
 * cite：引用要显示被引文章的标题、日期，由这里提供；点一处引用之后怎么办（follow）只有正文编辑器才给。links：打开一处链接。
 * painter：正文编辑器把格式刷接在这里。paste：粘贴交给谁。images：粘贴、拖进正文的图片文件交给谁。notes：批注画在哪些元素里。
 * 只用来显示内容的编辑器（历史版本的预览）不传这几样：文档模型完全一样，只是没有刷子，粘贴不了，放不进图片，也没有批注。
 */
export function createExtensions(host: {
  cite: CiteHost;
  links: LinkHost;
  painter?: PainterHost;
  paste?: PasteHost;
  images?: ImageHost;
  notes?: NotesHost;
}): Extensions {
  const { cite, links, painter, paste, images, notes } = host;
  return [
    Doc,
    StarterKit.configure({
      // 换成 figure.ts 的 Doc：最外层除了一段段文字，还可以有物体。
      document: false,
      blockquote: false,
      code: false,
      codeBlock: false,
      heading: false,
      horizontalRule: false,
      link: false,
      // 正文以横线结尾的，下面补一个空行：总得有地方接着写。以别的东西结尾的都不补
      trailingNode: { notAfter: ['bulletList', 'orderedList', 'figure'] },
      undoRedo: false,
      bulletList: { keepMarks: true },
      orderedList: { keepMarks: true },
    }),
    FontStyle,
    TextColor,
    Highlight,
    CursorMarks,
    ListsBesideFigures,
    ClearOnDelete,
    EnterOverBlocks,
    ComposeOverAll,
    NativeEdits,
    DragFromSelected,
    SelectReadOnly,
    ClipboardFromBody,
    AlignExtension.configure({
      types: ['paragraph'],
      alignments: [...ALIGNS],
      defaultAlignment: FOLLOW,
    }),
    // 占位提示每次重画时现取，跟着界面语言变（换语言时见 EditorController.relabel）。
    Placeholder.configure({ placeholder: () => t().editor.placeholder, showOnlyWhenEditable: true }),
    Citation(cite),
    Link(links),
    Figure,
    Caption,
    ImageNode(images),
    Table,
    TableRow,
    TableCell,
    TableHeader,
    TableRoles,
    Chat,
    ChatName,
    ChatMessage,
    HorizontalRule,
    ExtraKeys,
    Find,
    ...(notes ? [Notes(notes)] : []),
    UndoRedo.configure({ depth: UNDO_DEPTH, newGroupDelay: 500 }),
    ...(painter ? [Painter(painter)] : []),
    ...(paste ? [Paste(paste)] : []),
  ];
}
