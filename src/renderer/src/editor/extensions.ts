/**
 * 编辑器的文档模型（schema）与行为。
 *
 * 节点：段落、项目符号列表、编号列表、列表项、硬换行、文本。
 * 标记：加粗、斜体、下划线、删除线、textStyle（字体、字号）。段落可设对齐方式。
 * 以后要支持表格、图片时，在这里加扩展即可，旧文件不受影响。
 * 新加的格式要不要跟着格式刷走，见 painter.ts（标记自动跟着走；段落上的属性要在那里写明）。
 */

import { Extension, type CommandProps, type Extensions } from '@tiptap/core';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import { Placeholder } from '@tiptap/extensions';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Mapping } from '@tiptap/pm/transform';
import StarterKit from '@tiptap/starter-kit';
import { t } from '../../../shared/i18n';
import { ALIGNS, DEFAULT_ALIGN, isAlign, type Align } from '../../../shared/text';
import { findPlugin } from './find';
import { painterPlugin, type PainterHost } from './painter';

/** 撤销历史的深度：尽可能多地保留每一步。 */
export const UNDO_DEPTH = 20000;

// ---------------------------------------------------------------------------
// 字号（单位：磅）
// ---------------------------------------------------------------------------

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

const FontSize = Extension.create({
  name: 'jpFontSize',
  addGlobalAttributes() {
    return [
      {
        types: ['textStyle'],
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element: HTMLElement) => parseFontSizePt(element.style.fontSize),
            renderHTML: (attributes: Record<string, unknown>) => {
              const pt = typeof attributes.fontSize === 'number' ? normalizePt(attributes.fontSize) : null;
              return pt === null ? {} : { style: `font-size: ${pt}pt` };
            },
          },
        },
      },
    ];
  },
});

// ---------------------------------------------------------------------------
// 字体
// ---------------------------------------------------------------------------

/** 只允许字体名里出现的字符，避免把别的 CSS 夹带进行内样式。 */
export function sanitizeFontFamily(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (!v || v.length > 300) return null;
  return /^[\p{L}\p{N}\s,'"._-]+$/u.test(v) ? v : null;
}

const FontFamily = Extension.create({
  name: 'jpFontFamily',
  addGlobalAttributes() {
    return [
      {
        types: ['textStyle'],
        attributes: {
          fontFamily: {
            default: null,
            parseHTML: (element: HTMLElement) => sanitizeFontFamily(element.style.fontFamily),
            renderHTML: (attributes: Record<string, unknown>) => {
              const family = typeof attributes.fontFamily === 'string' ? sanitizeFontFamily(attributes.fontFamily) : null;
              return family === null ? {} : { style: `font-family: ${family}` };
            },
          },
        },
      },
    ];
  },
});

// ---------------------------------------------------------------------------
// 对齐
// ---------------------------------------------------------------------------

type AlignCommand = (...args: never[]) => (props: CommandProps) => boolean;

/**
 * 改对齐方式会改动段落节点，ProseMirror 因此会丢掉“接下来要输入的文字用什么格式”
 * （比如在空行上刚点了斜体、选了字号，还没开始打字）。Word 不会丢，这里也把它带过去。
 */
function keepPendingMarks<C extends AlignCommand>(command: C): C {
  const wrapped = (...args: Parameters<C>) => (props: CommandProps): boolean => {
    const pending = props.tr.storedMarks;
    const ok = command(...args)(props);
    if (ok && pending && props.dispatch && props.tr.selection.empty) props.tr.setStoredMarks(pending);
    return ok;
  };
  return wrapped as unknown as C;
}

/**
 * 段落刚生成、还没定下对齐方式时的临时值（编辑器里段落对齐方式的“缺省值”）：跟它前面那一段一样。
 * 只在一次编辑的处理过程中短暂出现，落定之前就换成四种对齐方式之一（见 alignPlugin），不会留在文档里。
 * 按回车另起一段时用不上它：TipTap 的 splitBlock 会把上一段的对齐方式带过去（属性默认 keepOnSplit）。
 */
const FOLLOW = 'follow';

/** pos 所在的那一段（pos 落在两段之间时，紧挨在它前面的那一段）的对齐方式；没有就是 null。 */
function alignAt(doc: PMNode, pos: number): Align | null {
  const $pos = doc.resolve(pos);
  let node: PMNode | null = $pos.parent;
  if (node.type.name !== 'paragraph') {
    node = $pos.nodeBefore;
    while (node && node.type.name !== 'paragraph') node = node.lastChild;
  }
  const value: unknown = node?.attrs.textAlign;
  return isAlign(value) ? value : null;
}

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
 * - 粘贴、拖放进来的段落：自己写了对齐方式的（比如从这个软件里复制的、网页上居中的）保持原样；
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
      transformPasted(slice, view) {
        const { doc, selection } = view.state;
        const pos = dropAt ?? selection.from;
        const content = settleAlign(slice.content, alignAt(doc, pos) ?? DEFAULT_ALIGN);
        const $pos = doc.resolve(pos);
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

const AlignExtension = TextAlign.extend({
  addCommands() {
    const base = this.parent?.();
    if (!base) return {};
    const out: Record<string, unknown> = { ...base };
    for (const name of ['setTextAlign', 'unsetTextAlign', 'toggleTextAlign'] as const) {
      const command = base[name] as AlignCommand | undefined;
      if (command) out[name] = keepPendingMarks(command);
    }
    return out as typeof base;
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), alignPlugin()];
  },
});

// ---------------------------------------------------------------------------
// 键盘
// ---------------------------------------------------------------------------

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
      Tab: () => this.editor.commands.insertContent({ type: 'text', text: '\t' }),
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
 * painter：正文编辑器把格式刷接在这里。只用来显示内容的编辑器（历史版本的预览）不传：文档模型完全一样，只是没有刷子。
 */
export function createExtensions(painter?: PainterHost): Extensions {
  return [
    StarterKit.configure({
      blockquote: false,
      code: false,
      codeBlock: false,
      heading: false,
      horizontalRule: false,
      link: false,
      // 不自动在文末补空段落：文档只在用户动手时才会变。
      trailingNode: false,
      undoRedo: { depth: UNDO_DEPTH, newGroupDelay: 500 },
      bulletList: { keepMarks: true },
      orderedList: { keepMarks: true },
    }),
    TextStyle,
    FontFamily,
    FontSize,
    AlignExtension.configure({
      types: ['paragraph'],
      alignments: [...ALIGNS],
      defaultAlignment: FOLLOW,
    }),
    // 占位提示每次重画时现取，跟着界面语言变（换语言时见 EditorController.relabel）。
    Placeholder.configure({ placeholder: () => t().editor.placeholder, showOnlyWhenEditable: true }),
    ExtraKeys,
    Find,
    ...(painter ? [Painter(painter)] : []),
  ];
}
