/**
 * 引用的规则里，两个进程都要用的：一处引用显示成什么字；一份正文引用了哪些文章，在哪儿引的。
 * 引用本身——编辑器里的那个节点，怎么引、怎么跳——见界面的 editor/citation.ts。
 *
 * 引用只写在引它的那篇文章里，被引的那篇不留任何记号，所以“谁引用了它”要倒过来到各篇正文里去找。
 * 文件里也不另外记账：从现在的正文里找出来的总是对的，记着的会过时。
 */

import { t } from './i18n';
import { makeSnippet, type Range, type Snippet } from './search';
import { formatStampDate } from './time';
import { CITE_SHOWS, type CiteShow, type CiteStyle, type DocJson } from './types';

/** 一处引用显示成哪种样子，从节点的属性里读。不认识的写法（比如以后的版本加的）按最基本的来；节点里原来的值不动。 */
export function citeStyle(attrs: Record<string, unknown> | undefined): CiteStyle {
  const show = attrs?.show as CiteShow;
  return { show: CITE_SHOWS.includes(show) ? show : 'date', paren: attrs?.paren !== false };
}

/**
 * 一处引用在正文里显示的字，例如“（2026年12月5日）”“《周末去了海边》”。target 是被引的文章现在的样子；已经不存在就是 null。
 * 标点（括号、书名号）和日期的写法跟着界面语言；没有标题的文章，哪种样子都只写日期。
 */
export function citeLabel(style: CiteStyle, target: { title: string; inherent: string } | null): string {
  const m = t().cite;
  const wrap = (inner: string): string => (style.paren ? m.paren(inner) : inner);
  if (!target) return wrap(m.missing);
  const date = formatStampDate(target.inherent, false);
  if (target.title === '' || style.show === 'date') return wrap(date);
  const title = m.titled(target.title);
  if (style.show === 'title') return wrap(title);
  return style.paren ? m.bothParen(title, date) : m.both(title, date);
}

/** 有引用的每一段（段落、单元格、题注、一条消息……）里的内容，按先后。 */
function citingLines(node: DocJson): DocJson[][] {
  const kids = Array.isArray(node.content) ? node.content.filter((kid) => !!kid && typeof kid === 'object') : [];
  return kids.some((kid) => kid.type === 'citation') ? [kids] : kids.flatMap(citingLines);
}

/** 正文里引用了哪些文章（id，每篇一次，按先后）。 */
export function docCites(doc: DocJson): string[] {
  const targets = citingLines(doc).flatMap((line) => line.map((node) => (node.type === 'citation' ? node.attrs?.target : null)));
  return [...new Set(targets.filter((id) => typeof id === 'string'))];
}

/** 列给人看时，一处引用前面、后面各带多少个字。后面的多带一些：显示几行由样式表定，放不下的在那里截断。 */
const BEFORE = 40;
const AFTER = 140;

/** 正文里引用 target 的每一处，按先后：它所在的那一行里前后的一截字，以及它在这一截里的位置。lookup：一篇文章现在的样子。 */
export function citePlaces(doc: DocJson, target: string, lookup: (id: string) => { title: string; inherent: string } | null): Snippet[] {
  return citingLines(doc).flatMap((line) => {
    let text = '';
    const found: Range[] = [];
    for (const { type, attrs, text: chars } of line) {
      const start = text.length;
      if (type === 'citation') text += citeLabel(citeStyle(attrs), lookup(String(attrs?.target)));
      else text += type === 'hardBreak' ? '\n' : (chars ?? '');
      if (type === 'citation' && attrs?.target === target) found.push([start, text.length]);
    }
    return found.map((range) => makeSnippet(text, range, BEFORE, AFTER));
  });
}
