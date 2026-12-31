/**
 * 链接：正文里的一截字，按住 ⌘（Windows、Linux 上是 Ctrl）点一下，就在浏览器里打开它的网址，和 Word 里一样。
 *
 * 它是文字上的一个标记（link），只记着网址（href）。显示的字就是正文，照样写、照样改，算字数，检索得到；
 * 可以就是网址本身，也可以另外起个名字，像 Markdown 里的 [名字](网址)。
 *
 * 规则：
 *   1. 链接都是用户自己插入的（右键菜单，或者菜单“插入 › 链接…”）。打的、粘贴进来的网址只是文字，不会自己变成链接；
 *      网页上带着链接的字，粘贴进来也只有字。在这个软件里复制的链接，粘贴过来还是链接。
 *   2. 它是内容，不是格式：清除格式不去掉它，格式刷不带它、也不刷掉它，粘贴成纯文本也带着它。
 *   3. 紧挨着链接，在它前面、后面打的字不在链接里；在它中间打字，是改它显示的字，网址不变。
 *   4. 点一下是放光标，和别的字一样；按住 ⌘ 点才打开。只读的文章里也能打开。
 *
 * 填网址的对话框在 components/LinkDialog.tsx，什么样的算网址在 shared/link.ts；软件自己不联网，打开它的是系统的浏览器（主进程的 openLink）。
 */

import { Mark } from '@tiptap/core';
import { Mark as PMMark, type Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { t } from '../../../shared/i18n';

/** 链接和界面之间的那点联系。 */
export interface LinkHost {
  /** 用户要打开一处链接。 */
  open(href: string): void;
}

// ---------------------------------------------------------------------------
// 哪儿有链接
// ---------------------------------------------------------------------------

/** 正文里的一处链接。 */
export interface LinkRef {
  href: string;
  from: number;
  to: number;
}

export const linkOf = (marks: readonly PMMark[]): PMMark | undefined => marks.find((mark) => mark.type.name === 'link');

/** 这组标记里的格式：除了链接都是。 */
export const formatOf = (marks: readonly PMMark[]): readonly PMMark[] => marks.filter((mark) => mark.type.name !== 'link');

/** 换成另一组格式；在不在链接里、在哪处链接里，都不变。 */
export const reformat = (marks: readonly PMMark[], format: readonly PMMark[]): readonly PMMark[] => linkOf(marks)?.addToSet(formatOf(format)) ?? formatOf(format);

/** 一段字里的各处链接；start 是这段字开头的位置。一处链接里有几个字加粗，还是一处。 */
export function linksIn(block: PMNode, start: number): LinkRef[] {
  const out: LinkRef[] = [];
  block.forEach((node, offset) => {
    const href = linkOf(node.marks)?.attrs.href as string | undefined;
    if (href === undefined) return;
    const from = start + offset;
    const last = out.at(-1);
    if (last?.to === from && last.href === href) last.to += node.nodeSize;
    else out.push({ href, from, to: from + node.nodeSize });
  });
  return out;
}

/** 选中的字整个在哪处链接里面；没有选中字的，光标在哪处中间（紧挨着的不算）。 */
export function linkAround({ $from, from, to, empty }: Pick<Selection, '$from' | 'from' | 'to' | 'empty'>): LinkRef | null {
  const gap = empty ? 1 : 0;
  return linksIn($from.parent, $from.start()).find((l) => l.from + gap <= from && to + gap <= l.to) ?? null;
}

/** 选中的字碰到了哪几处链接。没有选中字、选中的是一个物体，都是空的。 */
export function linksTouched(selection: Selection): LinkRef[] {
  if (selection instanceof NodeSelection) return [];
  const out: LinkRef[] = [];
  for (const { $from, $to } of selection.ranges) {
    $from.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (node.isTextblock) out.push(...linksIn(node, pos + 1).filter((l) => l.from < $to.pos && l.to > $from.pos));
      return !node.isTextblock;
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 写、去掉
// ---------------------------------------------------------------------------

/** 选中的字；没有选中是空的。不是一行纯文字的（跨了几段，里面有引用、换行）是 null。 */
export function wordsIn({ $from, $to }: Selection): string | null {
  if (!$from.sameParent($to)) return null;
  const { content } = $from.parent.cut($from.parentOffset, $to.parentOffset);
  return content.content.every((node) => node.isText) ? content.textBetween(0, content.size) : null;
}

/**
 * 在 selection 处写一处链接，显示成 text，格式和在那里打出来的一样。
 * text 是 null，或者那里本来就是这几个字：字不动，只给它们加上链接（原来是别的链接的，换成这一处）。
 * 光标到它后面，接着打的是普通的字。
 */
export function writeLink(state: EditorState, selection: Selection, href: string, text: string | null): Transaction {
  const { schema, tr } = state;
  const link = schema.marks.link!.create({ href });
  if (!selection.eq(state.selection)) tr.setSelection(selection);
  if (text === null || text.trim() === wordsIn(selection)?.trim()) {
    for (const { $from, $to } of selection.ranges) tr.addMark($from.pos, $to.pos, link);
  } else {
    tr.replaceSelectionWith(schema.text(text));
    tr.addMark(tr.selection.from - text.length, tr.selection.from, link);
  }
  return tr.setSelection(Selection.near(tr.selection.$to, -1)).scrollIntoView();
}

/** 去掉这几处链接，只留下字。 */
export function unlink(state: EditorState, links: readonly LinkRef[]): Transaction {
  const { tr } = state;
  for (const { from, to } of links) tr.removeMark(from, to, state.schema.marks.link);
  return state.storedMarks ? tr.ensureMarks(state.storedMarks) : tr;
}

/** 把 from 到 to 的字换成 text，格式不变；整个在一处链接里面的，换了还是那处链接。 */
export function replaceText(tr: Transaction, from: number, to: number, text: string): void {
  const link = linkAround(TextSelection.create(tr.doc, from, to));
  tr.insertText(text, from, to);
  if (link) tr.addMark(from, from + text.length, tr.doc.type.schema.marks.link!.create({ href: link.href }));
}

// ---------------------------------------------------------------------------
// 标记，点击
// ---------------------------------------------------------------------------

/** 编辑器认的那个“主”修饰键：macOS 上是 ⌘，其他系统是 Ctrl。 */
export const MAC = /Mac/.test(navigator.platform);

/** 按着的键是不是要打开链接。 */
const opens = (e: MouseEvent | KeyboardEvent): boolean => (MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey;

function linkPlugin(host: LinkHost): Plugin {
  return new Plugin({
    key: new PluginKey('jpLink'),
    // 接着打的字用什么格式，常常是从旁边的字上取来的（分段、刷格式……）。它在不在链接里不看这个，只看光标是不是在一处链接中间（规则 3）
    appendTransaction(_transactions, _oldState, { selection, storedMarks, tr }) {
      if (!storedMarks) return null;
      const marks = reformat(selection.$from.marks(), storedMarks);
      return PMMark.sameSet(marks, storedMarks) ? null : tr.setStoredMarks(marks);
    },
    view({ dom }) {
      // 按住 ⌘ 时，指着链接的指针换成一只手（见样式表）：这时点下去就打开
      const listening = new AbortController();
      const show = (on: boolean): void => void dom.toggleAttribute('data-opening', on);
      for (const type of ['keydown', 'keyup', 'mousemove'] as const) window.addEventListener(type, (e) => show(opens(e)), { signal: listening.signal });
      window.addEventListener('blur', () => show(false), { signal: listening.signal });
      return { destroy: () => listening.abort() };
    },
    props: {
      handleDOMEvents: {
        // 选中的字从一处链接前面开始，到它里面为止，再用输入法打字：先由编辑器去掉选中的，再开始组字。
        // 留给浏览器去换的话，它把组着的字放进链接里，再套上外面的颜色；编辑器把字挪出来，组字就断了，头一个字母留在正文里
        compositionstart(view) {
          const { tr, selection } = view.state;
          const { $from, $to, from, to } = selection;
          const link = linkAround({ $from: $to, from: to, to, empty: true });
          if (link && from < link.from) view.dispatch(tr.deleteSelection().ensureMarks($from.marksAcross($to) ?? PMMark.none));
          return false;
        },
      },
      handleClick(_view, _pos, event) {
        const link = (event.target as Element).closest<HTMLElement>('.jp-link');
        if (!link || event.button !== 0 || !opens(event)) return false;
        if (event.detail < 2) host.open(link.dataset.jpLink!); // 习惯双击的人，第二下不再打开一次
        return true;
      },
    },
  });
}

export function Link(host: LinkHost): Mark {
  return Mark.create({
    name: 'link',
    priority: 1000, // 排在别的标记外面：里面有几个字加粗，画出来也还是连着的一条
    inclusive: false,
    keepOnSplit: false,
    clearable: false,

    addAttributes() {
      return {
        href: {
          default: '',
          validate: 'string',
          parseHTML: (element: HTMLElement) => element.dataset.jpLink ?? '',
          renderHTML: ({ href }: Record<string, unknown>) => ({ href, 'data-jp-link': href }),
        },
      };
    },

    // 只认这个软件自己写的（规则 1）：复制出去的，和页面上画着的。后一种也要认：用输入法打字时，编辑器会把那一截照页面上的样子重新读一遍，
    // 认不出来，链接就没了
    parseHTML: () => [{ tag: '[data-jp-link]' }],
    // 复制出去的样子，粘贴到 Word、邮件里也是链接。页面上画的是下面的 <span>：真的 <a> 一点、一拖，浏览器有它自己的一套
    renderHTML: ({ HTMLAttributes }) => ['a', HTMLAttributes, 0],

    addMarkView() {
      return ({ mark }) => {
        const dom = document.createElement('span');
        const href = String(mark.attrs.href);
        dom.className = 'jp-link';
        dom.dataset.jpLink = href;
        dom.setAttribute('role', 'link');
        dom.addEventListener('mouseenter', () => (dom.title = t().link.tip(href, MAC ? '⌘' : 'Ctrl'))); // 现写：界面语言会换
        return { dom, contentDOM: dom, ignoreMutation: (m) => m.type === 'attributes' && m.target === dom };
      };
    },

    addProseMirrorPlugins() {
      return [linkPlugin(host)];
    },
  });
}
