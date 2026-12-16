/**
 * 字数统计：明细和状态栏、主进程数出来的是同一个数；汇总用的纯函数；打开统计只是看，什么都不会改。
 * 对话框本身（点哪里、显示成什么样）见 tests/e2e/stats.e2e.ts。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { buildRows, sortArticles } from '../../src/renderer/src/derive';
import { calendarOf, daysByDate, groupWords, levelsOf, longestOf, totalsOf, yearsOf } from '../../src/renderer/src/stats';
import type { ArticleMeta, DocJson } from '../../src/shared/types';
import { bootRenderer, paraDoc, select, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

describe('这篇文章的明细', () => {
  const p = (...content: DocJson[]): DocJson => ({ type: 'paragraph', attrs: { textAlign: 'justify' }, content });
  const text = (s: string): DocJson => ({ type: 'text', text: s });
  const item = (s: string): DocJson => ({ type: 'listItem', content: [p(text(s))] });
  const cite = { type: 'citation', attrs: { target: 'abc', quote: '被引的话', before: '', after: '', show: 'date', paren: true } };
  /** 各种东西都有一点：引用、段内换行（换行前后一行中文、一行英文）、空段落、列表。 */
  const mixed: DocJson = {
    type: 'doc',
    content: [
      p(text('他说：“等等……”'), cite, text('然后走了。')),
      p(text('第一行是“中文”'), { type: 'hardBreak' }, text('“Hello,” she said — don’t stop.')),
      p(),
      { type: 'bulletList', content: [item('买 3 本书'), item('iPhone·手机')] },
    ],
  };

  it('全文和选中部分的字数、字符数，都和状态栏上、主进程里的一样；引用显示的字不算', async () => {
    rig = await bootRenderer((main, categoryId) => {
      main.vault.createArticle({ categoryId, title: '标题不算', doc: mixed }, Date.now());
    });
    const { controller, main } = rig;
    const meta = main.vault.getMeta(rig.current());
    const { all, selection } = controller.textDetail();
    expect(all).toMatchObject({ words: meta.words, chars: meta.chars, han: 19, punct: 10, latin: 6, numbers: 1, other: 0, paragraphs: 4, sentences: 5 });
    expect(controller.getSnapshot()).toMatchObject({ words: meta.words, chars: meta.chars });
    expect(selection).toBeNull();

    const size = controller.editor.state.doc.content.size;
    let seed = 7;
    const pick = (n: number): number => (seed = (seed * 1664525 + 1013904223) >>> 0) % n;
    for (let i = 0; i < 200; i++) {
      const [from, to] = [pick(size), pick(size)].sort((a, b) => a - b) as [number, number];
      controller.editor.commands.setTextSelection({ from, to });
      await Promise.resolve(); // 状态栏在每次变化之后的下一拍才更新
      const snap = controller.getSnapshot();
      const picked = controller.textDetail().selection;
      expect([picked?.words ?? 0, picked?.chars ?? 0], `${from}–${to}`).toEqual([snap.selWords, snap.selChars]);
    }
  });

  it('打开统计、查每天写了多少，都不算修改，也不同步；没有文章时直接看整个文件', async () => {
    rig = await bootRenderer((main, categoryId) => {
      main.vault.createArticle({ categoryId, doc: paraDoc('今天写了八个字。') }, new Date(2026, 11, 8, 12).getTime());
    });
    const { actions, getState, main } = rig;
    select(rig, '八个字');
    const before = { seq: main.vault.mutationCount, log: main.log.length };
    await actions.runCommand('showStats');
    expect(getState().dialog).toEqual({ kind: 'stats', tab: 'entry', scope: 'all' });
    const { api } = await import('../../src/renderer/src/api');
    expect(await api.getWritingLog([rig.current()])).toEqual([{ day: '2026-12-08', added: 8, removed: 0, entries: 1 }]);
    await main.settle();
    expect(main.log.slice(before.log).filter((line) => line.startsWith('>'))).toEqual(['> getWritingLog([1])']);
    expect(main.vault.mutationCount).toBe(before.seq);
    expect(getState().info?.dirty).toBe(false);

    rig.store.closeDialog();
    await actions.selectArticle(null);
    await actions.runCommand('showStats');
    expect(getState().dialog).toEqual({ kind: 'stats', tab: 'file', scope: 'all' });
  });

  it('从统计里点开一篇：对话框关掉；列表里现在没有它的话，换到看得见它的视图', async () => {
    rig = await bootRenderer((main, categoryId) => {
      main.vault.createArticle({ categoryId, title: '旧的', inherent: '2020-01-01T00:00:00', doc: paraDoc('很久以前') }, 1);
      main.vault.createArticle({ categoryId, title: '新的', inherent: '2026-12-01T00:00:00', doc: paraDoc('最近') }, 2);
    });
    const { actions, getState, store } = rig;
    const old = [...getState().articles.values()].find((a) => a.title === '旧的')!.id;
    actions.setTimeSel({ kind: 'year', year: '2026' });
    store.openDialog({ kind: 'stats', tab: 'file', scope: 'all' });
    await actions.openFromStats(old);
    expect(getState()).toMatchObject({ currentId: old, dialog: null, timeSel: null });
  });
});

describe('汇总', () => {
  const article = (id: string, inherent: string, words: number, more: Partial<ArticleMeta> = {}): ArticleMeta =>
    ({ id, title: id, categoryId: 'c1', tagIds: [], inherent: `${inherent}T08:00:00`, createdAt: 0, editedAt: 0, deletedAt: null, words, ...more }) as ArticleMeta;
  const list = [
    article('a', '2026-12-08', 100, { tagIds: ['t1', 't2'] }),
    article('b', '2026-12-08', 50, { categoryId: 'c2', tagIds: ['t2'] }),
    article('c', '2026-11-30', 7),
    article('d', '2024-02-29', 0, { categoryId: 'c2' }),
  ];

  it('合计、各类别和标签、最长的几篇', () => {
    expect(totalsOf(list)).toEqual({ entries: 4, words: 157, average: 39, days: 3 });
    expect(totalsOf([])).toEqual({ entries: 0, words: 0, average: 0, days: 0 });
    const named = (...ids: string[]): { id: string; name: string }[] => ids.map((id) => ({ id, name: id.toUpperCase() }));
    expect(groupWords(list, named('c1', 'c2', 'c3'), (a) => [a.categoryId])).toEqual([
      { id: 'c1', name: 'C1', entries: 2, words: 107 },
      { id: 'c2', name: 'C2', entries: 2, words: 50 },
    ]);
    expect(groupWords(list, named('t1', 't2'), (a) => a.tagIds).map((g) => [g.id, g.entries, g.words])).toEqual([
      ['t2', 2, 150],
      ['t1', 1, 100],
    ]);
    expect(longestOf(list, 2).map((a) => a.id)).toEqual(['a', 'b']);
  });

  it('归到各年、各月、各天', () => {
    const years = yearsOf(daysByDate(list));
    expect(years.map((y) => y.year)).toEqual(['2024', '2026']);
    const y2026 = years[1]!;
    expect(y2026.total).toEqual({ added: 157, removed: 0, entries: 3 });
    expect(y2026.months.map((w) => w.added)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7, 150]);
    expect(y2026.days.get('2026-12-08')).toEqual({ day: '2026-12-08', added: 150, removed: 0, entries: 2 });
    expect(years[0]!.total).toEqual({ added: 0, removed: 0, entries: 1 });
  });

  it('一年的日历：每天正好一格，一列七格，从周一到周日', () => {
    for (const year of ['0001', '1900', '2000', '2023', '2024', '2026', '2028', '9999']) {
      const weeks = calendarOf(year);
      expect(weeks.every((week) => week.length === 7), year).toBe(true);
      const days = weeks.flat().filter((day) => day !== null);
      const leap = ['2000', '2024', '2028'].includes(year);
      expect([days[0], days.at(-1), new Set(days).size], year).toEqual([`${year}-01-01`, `${year}-12-31`, leap ? 366 : 365]);
      expect([...days].sort(), year).toEqual(days);
      for (const week of weeks) {
        week.forEach((day, i) => day && expect((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7, day).toBe(i));
      }
    }
  });

  it('日历格子的深浅：没写是 0；写了的按多少分成四等份，偶尔一天特别多也不会把别的日子都压成最浅', () => {
    const of = (...words: number[]): ((n: number) => number) => levelsOf(words.map((added) => ({ added, removed: 0, entries: 1 })));
    const level = of(10, 20, 30, 40, 50, 60, 70, 100_000, 0);
    expect([0, 10, 20, 30, 40, 50, 60, 70, 100_000].map(level)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
    expect(of(5)(5)).toBe(4);
    expect(of()(0)).toBe(0);
  });

  it('按字数排序，不按月分组；按时间排时，每个月的小标题带着篇数和字数', () => {
    expect(sortArticles(list, 'words', true).map((a) => a.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(sortArticles(list, 'words', false).map((a) => a.id)).toEqual(['d', 'c', 'b', 'a']);
    expect(buildRows(list, 'words').every((row) => row.kind === 'item')).toBe(true);
    const headers = buildRows(sortArticles(list, 'inherent', true), 'inherent').flatMap((row) => (row.kind === 'header' ? [[row.month, row.count, row.words]] : []));
    expect(headers).toEqual([
      ['2026-12', 2, 150],
      ['2026-11', 1, 7],
      ['2024-02', 1, 0],
    ]);
  });
});
