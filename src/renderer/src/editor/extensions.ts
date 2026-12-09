/**
 * 编辑器的文档模型（schema）与行为。
 *
 * 节点：段落、项目符号列表、编号列表、列表项、硬换行、文本。
 * 标记：加粗、斜体、下划线、删除线、textStyle（字体、字号）。段落可设对齐方式。
 * 以后要支持表格、图片时，在这里加扩展即可，旧文件不受影响。
 */

import { Extension, type CommandProps, type Extensions } from '@tiptap/core';
import TextAlign from '@tiptap/extension-text-align';
import { TextStyle } from '@tiptap/extension-text-style';
import { Placeholder } from '@tiptap/extensions';
import StarterKit from '@tiptap/starter-kit';
import { t } from '../../../shared/i18n';
import { findPlugin } from './find';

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

const Align = TextAlign.extend({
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

export function createExtensions(): Extensions {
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
    Align.configure({
      types: ['paragraph'],
      alignments: ['left', 'center', 'right', 'justify'],
      defaultAlignment: null,
    }),
    // 占位提示每次重画时现取，跟着界面语言变（换语言时见 EditorController.relabel）。
    Placeholder.configure({ placeholder: () => t().editor.placeholder, showOnlyWhenEditable: true }),
    ExtraKeys,
    Find,
  ];
}
