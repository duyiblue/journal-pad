/**
 * 导出：写成纯文字是什么样；导出的是哪几篇、按什么顺序；导出之前，刚打的字都已经交给主进程。
 * 排成 PDF、加密、对话框、写文件见 tests/e2e/export.e2e.ts，加密本身见 tests/unit/encrypt-pdf.test.ts。
 */

import { Editor } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createExtensions } from '../../src/renderer/src/editor/extensions';
import { entryText, openEntry } from '../../src/renderer/src/exportText';
import type { ExportEntry } from '../../src/shared/export';
import { setLang } from '../../src/shared/i18n';
import { docToText, EMPTY_DOC } from '../../src/shared/text';
import type { DocJson, Note } from '../../src/shared/types';
import { bootRenderer, PW, typeText, type Rig } from './harness';

// ---------------------------------------------------------------------------
// 写成纯文字
// ---------------------------------------------------------------------------

const editor = new Editor({
  content: EMPTY_DOC,
  extensions: createExtensions({
    cite: { lookup: (id) => (id === 'sea' ? { title: '去年的海', inherent: '2025-11-20T09:00:00', trashed: false } : null) },
    links: { open: () => undefined },
    notes: { element: () => document.createElement('div') },
  }),
});

const text = (value: string, ...marks: DocJson['marks'] & object): DocJson => ({ type: 'text', text: value, ...(marks.length ? { marks } : {}) });
const link = (href: string) => ({ type: 'link', attrs: { href } });
const inline = (content: string | DocJson[]): DocJson[] => (typeof content !== 'string' ? content : content ? [text(content)] : []);
const p = (content: string | DocJson[] = ''): DocJson => ({ type: 'paragraph', attrs: { textAlign: 'justify' }, content: inline(content) });
const list = (type: 'bulletList' | 'orderedList', items: DocJson[][], start = 1): DocJson => ({
  type,
  ...(type === 'orderedList' ? { attrs: { start, type: null } } : {}),
  content: items.map((content) => ({ type: 'listItem', content })),
});
const figure = (body: DocJson, caption = ''): DocJson => ({ type: 'figure', attrs: { align: 'center', width: null }, content: [body, { type: 'caption', content: inline(caption) }] });
const image: DocJson = { type: 'image', attrs: { src: 'Qm3xV8tPq0Lr7c2YkJd4hA', width: 40, height: 30 } };
const table = (...rows: string[][]): DocJson => ({
  type: 'table',
  attrs: { widths: null },
  content: rows.map((row, i) => ({ type: 'tableRow', content: row.map((cell) => ({ type: i ? 'tableCell' : 'tableHeader', attrs: { colspan: 1, rowspan: 1 }, content: [p(cell)] })) })),
});
const chat = (name: string, ...lines: ['them' | 'me', string, string?][]): DocJson => ({
  type: 'chat',
  content: [{ type: 'chatName', content: inline(name) }, ...lines.map(([side, said, time = null]) => ({ type: 'chatMessage', attrs: { side, time }, content: inline(said) }))],
});

/** 一条批注，批的是正文里的 quote；空的是批整篇，正文里没有的是那段话后来没有了。day：写在 2030 年 3 月几日。 */
function note(doc: DocJson, quote: string, day: number, words: string): Note {
  const plain = docToText(doc);
  const at = plain.indexOf(quote);
  const passage = quote ? { quote, before: plain.slice(Math.max(0, at - 24), Math.max(0, at)), after: at < 0 ? '' : plain.slice(at + quote.length, at + quote.length + 24), at: at < 0 ? null : at } : null;
  const time = new Date(2030, 2, day, 8, 25).getTime();
  return { id: `n${day}${words}`, text: words, createdAt: time, editedAt: time, passage };
}

function write(content: DocJson[], notes: [quote: string, day: number, words: string][] = [], about: Partial<ExportEntry> = {}): string {
  const doc: DocJson = { type: 'doc', content };
  const entry: ExportEntry = { title: '海边', inherent: '2026-12-05T21:30:00', stars: 0, category: '日记', tags: [], doc, notes: notes.map((n) => note(doc, ...n)), ...about };
  return entryText(entry, openEntry(editor, entry));
}

/** 只看正文：标题那几行（海边 / 日期、类别 / 空行）不要。 */
const body = (...args: Parameters<typeof write>): string => write(...args).split('\n').slice(3).join('\n');

afterEach(() => setLang('zh'));

describe('写成纯文字', () => {
  it('标题，下面一行是固有时间、类别、标签、星；没有的不写，没有标题的用日期', () => {
    expect(write([p('一'), p(), p('二')], [], { tags: ['旅行', '家人'], stars: 2 })).toBe('海边\n2026年12月5日 周六 21:30 · 类别：日记 · 标签：旅行、家人 · ★★\n\n一\n\n二');
    expect(write([p('一')], [], { title: ' ' })).toBe('2026年12月5日\n2026年12月5日 周六 21:30 · 类别：日记\n\n一');
    expect(write([p()])).toBe('海边\n2026年12月5日 周六 21:30 · 类别：日记');
    setLang('en');
    expect(write([p('One')], [], { title: 'Sea', category: 'Diary', tags: ['travel', 'family'], stars: 3 })).toBe('Sea\nSat, Dec 5, 2026 21:30 · Category: Diary · Tags: travel, family · ★★★\n\nOne');
  });

  it('列表：项目符号、编号都在，往里一级缩进一点；一项里有好几段的，对齐着写', () => {
    const inner = list('orderedList', [[p('甲'), p('甲的第二段')], [p('乙'), list('bulletList', [[p('最里面')]])]], 9);
    expect(body([p('前'), list('bulletList', [[p('一'), inner], [p([text('二'), { type: 'hardBreak' }, text('换行')])]]), p('后')])).toBe(
      ['前', '- 一', '  9. 甲', '     甲的第二段', '  10. 乙', '      - 最里面', '- 二', '  换行', '后'].join('\n'),
    );
  });

  it('图片只写“[图片]”，后面跟着题注；表格、聊天记录和复制出去时一样；横线是三个减号', () => {
    expect(body([p('一'), { type: 'horizontalRule' }, p('二')])).toBe('一\n---\n二');
    expect(body([figure(image, '傍晚的海'), figure(image)])).toBe('[图片] 傍晚的海\n[图片]');
    expect(body([figure(table(['时间', '做了什么'], ['18:00', '看日落']), '安排')])).toBe('时间\t做了什么\n18:00\t看日落\n安排');
    expect(body([figure(chat('小林', ['them', '到了吗', '2026-12-05T18:30:00'], ['me', '快了']))])).toBe('2026年12月5日 18:30\n小林：到了吗\n我：快了');
    expect(body([figure(chat('小林', ['me', '在吗'], ['me', '到了说一声'], ['them', '']))])).toBe('小林\n我：在吗\n我：到了说一声'); // 对方没说话，也看得出是和谁
    setLang('en');
    expect(body([figure(image, 'Dusk')])).toBe('[Image] Dusk');
  });

  it('链接后面写上网址，显示的就是网址的不重复；引用写成它显示的字', () => {
    const bold = { type: 'bold' };
    expect(body([p([text('看'), text('这篇', link('https://a.com/')), text('文章', link('https://a.com/'), bold), text('，和'), text('https://b.com', link('https://b.com')), text('。')])])).toBe('看这篇文章 <https://a.com/>，和https://b.com。');
    expect(body([p([text('b.com', link('https://b.com')), text('，'), text('me@b.com', link('mailto:me@b.com'))])])).toBe('b.com，me@b.com');
    const cite = (target: string): DocJson => ({ type: 'citation', attrs: { target, quote: null, before: '', after: '', show: 'title', paren: true } });
    expect(body([p([text('见'), cite('sea'), cite('gone')])])).toBe('见（《去年的海》）（引用的文章已不存在）');
  });

  it('批注写在它批的那段话下面，每一行前面一个“>”；批整篇的、那段话已经没有了的，写在最后', () => {
    const notes: Parameters<typeof write>[1] = [
      ['坐了很久', 18, '那时候真好。\n\n现在很少了。'],
      ['坐了很久', 20, '又过了两天。'],
      ['没说话', 19, '是她先不说的。'],
      ['', 21, '还是喜欢。'],
      ['后来删掉的话', 22, '可惜了。'],
    ];
    expect(body([p('坐了很久，没说话。'), p('回家。')], notes)).toBe(
      [
        '坐了很久，没说话。',
        '> 2030年3月18日 08:25 · “坐了很久”',
        '> 那时候真好。',
        '>',
        '> 现在很少了。',
        '>',
        '> 2030年3月20日 08:25 · “坐了很久”',
        '> 又过了两天。',
        '>',
        '> 2030年3月19日 08:25 · “没说话”',
        '> 是她先不说的。',
        '回家。',
        '',
        '> 2030年3月21日 08:25 · 整篇',
        '> 还是喜欢。',
        '>',
        '> 2030年3月22日 08:25 · 原文里已经没有这段话了：“后来删掉的话”',
        '> 可惜了。',
      ].join('\n'),
    );
  });

  it('批在列表里、图片上、最后一段上的，也都在自己的地方', () => {
    const content = [list('bulletList', [[p('一'), list('bulletList', [[p('里面')]])], [p('二')]]), figure(chat('小林', ['them', '到了吗'], ['me', '快了'])), p('最后')];
    expect(body(content, [['里面', 1, '甲'], ['一', 2, '乙'], ['到了吗', 3, '丙'], ['最后', 4, '丁']]).replace(/2030年3月(\d)日 08:25 · /g, '$1 ')).toBe(
      ['- 一', '  > 2 “一”', '  > 乙', '  - 里面', '    > 1 “里面”', '    > 甲', '- 二', '小林：到了吗', '我：快了', '> 3 “到了吗”', '> 丙', '最后', '> 4 “最后”', '> 丁'].join('\n'),
    );
  });
});

// ---------------------------------------------------------------------------
// 导出哪几篇
// ---------------------------------------------------------------------------

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const OPTIONS = { format: 'pdf', encrypt: true, password: PW } as const;

/** 几篇文章，标题和固有时间照着写；返回各自的 id。 */
async function entriesOf(r: Rig, titles: [title: string, day: string][]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const [title, day] of titles) {
    await r.actions.newArticle();
    ids[title] = r.current();
    r.actions.changeTitle(title);
    await r.actions.patchArticle(ids[title], { inherent: `${day}T08:00:00` });
  }
  await r.main.settle();
  return ids;
}

describe('导出哪几篇', () => {
  it('这一篇；列表里列着的那些，顺序也一样；全部的不算回收站里的', async () => {
    const r = (rig = await bootRenderer());
    const { 甲, 乙, 丙, 丁 } = await entriesOf(r, [['甲', '2026-01-01'], ['乙', '2026-03-01'], ['丙', '2026-02-01'], ['丁', '2026-04-01']]);
    await r.actions.trashArticle(丁!);
    await r.actions.selectArticle(丙!);
    expect(r.actions.exportIds('entry')).toEqual([丙]);
    expect(r.actions.exportIds('all')).toEqual([乙, 丙, 甲]); // 默认从新到旧，和列表一样
    r.actions.updatePrefs({ sortDesc: false });
    expect(r.actions.exportIds('all')).toEqual([甲, 丙, 乙]);
    r.actions.visibleIds.current = [乙!, 甲!]; // 列表组件写下的，现在列着哪几篇
    expect(r.actions.exportIds('list')).toEqual([乙, 甲]);
  });

  it('刚打的字先交给主进程再导出；导出不算修改', async () => {
    const r = (rig = await bootRenderer());
    await entriesOf(r, [['甲', '2026-01-01']]);
    await r.actions.saveFile();
    typeText(r.controller, '刚打的字');
    r.main.exportNames = ['甲.pdf'];
    r.setState({ dialog: { kind: 'export' } });
    expect(await r.actions.submitExport('entry', OPTIONS)).toBeNull();
    expect(r.main.exported).toEqual([{ ids: [r.current()], ...OPTIONS }]);
    expect(r.main.text(r.current())).toBe('刚打的字');
    expect(r.getState().dialog).toBeNull();
    expect(r.getState().toasts.at(-1)?.message).toBe('已导出 1 篇文章：甲.pdf');
  });

  it('密码不对、选位置时取消：都没有导出，对话框还开着', async () => {
    const r = (rig = await bootRenderer());
    await entriesOf(r, [['甲', '2026-01-01']]);
    r.setState({ dialog: { kind: 'export' } });
    r.main.exportNames = ['甲.txt'];
    expect(await r.actions.submitExport('entry', { ...OPTIONS, password: 'wrong' })).toBe('密码不正确，请再试一次。');
    expect(r.main.exportNames).toEqual(['甲.txt']); // 密码不对，就不会走到选位置那一步
    r.main.exportNames = [];
    expect(await r.actions.submitExport('entry', OPTIONS)).toBe('');
    expect(r.main.exported).toEqual([]);
    expect(r.getState().dialog).toEqual({ kind: 'export' });
  });

  it('有修改没能交给主进程的那一篇，不悄悄导出一份旧的', async () => {
    const r = (rig = await bootRenderer());
    const { 甲, 乙 } = await entriesOf(r, [['甲', '2026-01-01'], ['乙', '2026-02-01']]);
    const { updateArticle } = r.main.handlers;
    r.main.handlers.updateArticle = () => {
      throw new Error('太大了');
    };
    typeText(r.controller, '交不出去的字');
    r.main.exportNames = ['乙.pdf', '甲.pdf'];
    expect(await r.actions.submitExport('all', OPTIONS)).toContain('没能存进后台');
    expect(await r.actions.submitExport('entry', OPTIONS)).toContain('没能存进后台');
    expect(r.main.exported).toEqual([]);
    r.main.handlers.updateArticle = updateArticle!;
    expect(await r.actions.submitExport('all', OPTIONS)).toBeNull(); // 又交得出去了
    expect(r.main.exported[0]!.ids).toEqual([乙, 甲]);
  });
});
