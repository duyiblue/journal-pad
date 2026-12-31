/**
 * 导出成纯文字：标题，写明是哪一天、哪个类别的一行，然后是正文。
 *
 * 正文一段一行，和软件里看到的一样。列表的每一项前面是“- ”或编号，往里一级就往里缩；图片只写“[图片]”；
 * 表格、聊天记录和复制到别的软件里时一样；链接后面写上网址。批注写在它批的那段话下面，像 Markdown 里的引用那样，每一行前面一个“>”。
 */

import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import type { ExportEntry } from '../../shared/export';
import { t } from '../../shared/i18n';
import { toHref } from '../../shared/link';
import { formatStamp, formatStampDate, toLocalStamp } from '../../shared/time';
import type { Note } from '../../shared/types';
import { buildDoc } from './editor/buildDoc';
import { figureText, leafText } from './editor/figure';
import { linksIn } from './editor/link';
import { changeNotes, noteLabel, notesIn, placeNotes, type NoteGroup } from './editor/notes';

/** 一篇文章放进编辑器里的样子，批注各在自己的地方（见 notesIn）。 */
export function openEntry(editor: Editor, { doc, notes }: ExportEntry): EditorState {
  const blank = EditorState.create({ doc: buildDoc(editor.schema, doc).node, plugins: editor.state.plugins });
  return blank.apply(changeNotes(blank.tr, { placed: placeNotes(blank.doc, notes) }));
}

/** 一篇文章的题目：没有标题的，用它的日期。 */
export function headingOf({ title, inherent }: ExportEntry): string {
  return title.trim() || formatStampDate(inherent, false);
}

/** 题目下面那一行：固有时间、类别、标签、星。没有的不写。 */
export function aboutOf({ inherent, category, tags, stars }: ExportEntry): string {
  const m = t().export;
  return [formatStamp(inherent), m.category(category), tags.length > 0 && m.tags(tags), '★'.repeat(stars)].filter(Boolean).join(' · ');
}

/** 一条批注是什么时候写的。 */
export function writtenAt(note: Note): string {
  return formatStamp(toLocalStamp(note.createdAt), false);
}

/** 一行字。一处链接显示的不是网址的，后面写上它的网址。 */
function lineOf(block: PMNode): string {
  const links = linksIn(block, 0);
  let line = '';
  block.forEach((node, offset) => {
    line += node.text ?? leafText(node);
    const link = links.find(({ to }) => to === offset + node.nodeSize);
    if (link && toHref(block.textBetween(link.from, link.to)) !== link.href) line += ` <${link.href}>`;
  });
  return line;
}

function textOf(block: PMNode): string {
  if (block.type.name !== 'figure') return block.isTextblock ? lineOf(block) : leafText(block);
  const text = figureText(block, 0, block.content.size);
  return block.firstChild!.type.name === 'image' ? [t().export.image, text].filter(Boolean).join(' ') : text;
}

/** 写成纯文字。state 是 openEntry 给的。 */
export function entryText(entry: ExportEntry, state: EditorState): string {
  const { groups } = notesIn(state);
  const lines = [headingOf(entry), aboutOf(entry), ''];
  /** 写几行字。first、rest：头一行、往下的行前面各有什么。 */
  const write = (text: string, first: string, rest = first): void => {
    for (const [i, line] of text.split('\n').entries()) lines.push(line ? (i ? rest : first) + line : (i ? rest : first).trimEnd());
  };
  /** 每条先写是什么时候写的、批的是什么。这里画不出线，所以批一段话的，总要写明是哪一段。 */
  const writeNotes = (here: readonly NoteGroup[], indent: string): void => {
    const notes = here.flatMap(({ kind, notes }) =>
      notes.map((note) => `${[writtenAt(note), noteLabel(kind, note.passage?.quote ?? null)].filter(Boolean).join(' · ')}\n${note.text}`),
    );
    if (notes.length > 0) write(notes.join('\n\n'), `${indent}> `);
  };
  /** parent 里的一段一段；start 是它里面开头的位置。 */
  const walk = (parent: PMNode, start: number, first: string, rest: string): void =>
    parent.forEach((block, offset, i) => {
      const at = start + offset;
      const lead = i ? rest : first;
      if (block.type.name === 'bulletList' || block.type.name === 'orderedList') {
        block.forEach((item, inside, n) => {
          const mark = block.type.name === 'orderedList' ? `${Number(block.attrs.start) + n}. ` : '- ';
          walk(item, at + inside + 2, (n ? rest : lead) + mark, rest + ' '.repeat(mark.length));
        });
      } else write(textOf(block), lead, rest);
      writeNotes(groups.filter((group) => group.at === at + block.nodeSize), rest);
    });
  walk(state.doc, 0, '', '');
  lines.push('');
  writeNotes(groups.filter((group) => group.kind !== 'passage'), '');
  return lines.join('\n').trimEnd();
}
