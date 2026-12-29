/**
 * 被引用：有几篇文章引用了它、每年各有几篇、排名；从被引列表跳到引用它的地方、再返回；永久删除时的提醒。
 * 一份正文引用了谁、在哪儿引的，见 tests/unit/cite.test.ts；对话框看起来、点起来怎样，见 tests/e2e/cited.e2e.ts。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { citedByYear, citedCounts, citingOf, rankCited } from '../../src/renderer/src/cited';
import { en } from '../../src/shared/i18n/en';
import { zh } from '../../src/shared/i18n/zh';
import type { ArticleMeta, DocJson } from '../../src/shared/types';
import { bootRenderer, caretIn, paraDoc, select, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const text = (s: string): DocJson => ({ type: 'text', text: s });
const cite = (target: string, show = 'date'): DocJson => ({ type: 'citation', attrs: { target, quote: null, before: '', after: '', show, paren: true } });
const p = (...content: DocJson[]): DocJson => ({ type: 'paragraph', attrs: { textAlign: 'justify' }, content });
const whole = (...content: DocJson[]): DocJson => ({ type: 'doc', content });

describe('数有几篇', () => {
  const entry = (id: string, inherent: string, cites: string[] = [], deletedAt: number | null = null): ArticleMeta => ({
    id, title: id, categoryId: 'c', tagIds: [], stars: 0, inherent: `${inherent}T08:00:00`, createdAt: 0, editedAt: 0, deletedAt,
    words: 0, chars: 0, excerpt: '', noteCount: 0, noteWords: 0, cites, modifiedCount: 0, versionCount: 0, dirty: false, isNew: false,
  });
  const entries = [
    entry('海边', '2022-12-05'),
    entry('读书', '2022-12-20', ['海边']),
    entry('一年后', '2023-12-05', ['海边', '读书', '早就删掉的']),
    entry('搬家', '2024-03-02', ['海边', '读书']),
    entry('婚礼', '2024-07-19', ['搬家']),
    entry('删了的', '2025-01-01', ['海边', '婚礼'], 1),
    entry('也删了', '2021-01-01', [], 1),
    entry('提到删了的', '2025-06-01', ['也删了']),
  ];
  const all = new Map(entries.map((a) => [a.id, a]));

  it('引用它的文章，新的在前；回收站里的不算，还原之后又算', () => {
    expect(citingOf(entries, '海边').map((a) => a.id)).toEqual(['搬家', '一年后', '读书']);
    expect(citingOf(entries, '婚礼')).toEqual([]);
    expect(Object.fromEntries(citedCounts(entries))).toEqual({ 海边: 3, 读书: 2, 搬家: 1, 早就删掉的: 1, 也删了: 1 });
    const restored = entries.map((a) => ({ ...a, deletedAt: null }));
    expect(citingOf(restored, '海边').map((a) => a.id)).toEqual(['删了的', '搬家', '一年后', '读书']);
    expect(citedCounts(restored).get('婚礼')).toBe(1);
  });

  it('排名：多的在前，一样多的名次相同、新的在前；没被引用过的、在回收站里的、已经不存在的不列', () => {
    const more = new Map(all).set('又一篇', entry('又一篇', '2026-01-01', ['婚礼', '提到删了的']));
    expect(rankCited(more).map((x) => [x.rank, x.meta.id, x.count])).toEqual([
      [1, '海边', 3],
      [2, '读书', 2],
      [3, '提到删了的', 1],
      [3, '婚礼', 1],
      [3, '搬家', 1],
    ]);
    expect(rankCited(new Map())).toEqual([]);
  });

  it('每年几篇：从最早的一年数到今年，中间没有的年份也在；空得太久的那一截断开', () => {
    const years = (...dates: string[]) => citedByYear(dates.map((d) => entry(d, d)), 2026).map((y) => y && `${y.year}:${y.count}`);
    expect(years('2024-07-19', '2022-12-20', '2024-01-01')).toEqual(['2022:1', '2023:0', '2024:2', '2025:0', '2026:0']);
    expect(years('2026-01-01')).toEqual(['2026:1']);
    expect(years('2027-01-01')).toEqual(['2026:0', '2027:1']); // 固有时间可以定在以后
    expect(years('1998-05-01', '1999-05-01')).toEqual(['1998:1', '1999:1', null, '2026:0']);
    expect(years('0202-05-01', '2025-05-01')).toEqual(['202:1', null, '2025:1', '2026:0']);
    // 刚好空十二年的还一年一年地列，再多一年就断开
    expect(years('2013-01-01')).toHaveLength(14);
    expect(years('2012-01-01')).toEqual(['2012:1', null, '2026:0']);
  });
});

/** “海边”被三篇引用：“一年后”引了两处（一处在段落里，一处在列表里），“搬家”一处，“删了的”在回收站里。 */
async function cited(): Promise<{ r: Rig; sea: string; year: string; move: string; gone: string }> {
  const id: Record<string, string> = {};
  const r = (rig = await bootRenderer((main, categoryId) => {
    const add = (title: string, inherent: string, doc: DocJson): string => main.vault.createArticle({ categoryId, title, inherent: `${inherent}T08:00:00`, doc }, Date.now()).id;
    id.sea = add('海边', '2022-12-05', paraDoc('浪很大，风也很大。'));
    id.year = add('一年后', '2023-12-05', whole(
      p(text('又去了'), cite(id.sea), text('那片海。')),
      { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('重读'), cite(id.sea, 'title'), text('。'))] }] },
    ));
    id.move = add('搬家', '2024-03-02', whole(p(text('找到一个贝壳，见'), cite(id.sea))));
    id.gone = add('删了的', '2025-01-01', whole(p(cite(id.sea))));
    main.vault.trash([id.gone], Date.now());
  }));
  await r.actions.selectArticle(id.sea!);
  await r.main.settle();
  return { r, sea: id.sea!, year: id.year!, move: id.move!, gone: id.gone! };
}

/** 屏幕上标着的那处引用，在它那一段里前面是什么字；没有标着是 null。 */
async function marked(r: Rig): Promise<string | null> {
  const { markedPassage } = await import('../../src/renderer/src/editor/citation');
  const { doc, selection } = r.controller.editor.state;
  const range = markedPassage(r.controller.editor.state);
  if (!range) return null;
  expect(doc.nodeAt(range.from)?.type.name).toBe('citation');
  expect([range.to, selection.from]).toEqual([range.from + 1, range.from + 1]); // 标的只是这一处，光标在它后面
  return doc.textBetween(doc.resolve(range.from).start(), range.from);
}

/** 屏幕上开着的被引列表：看的是哪篇、每一处写着什么。没开着是 null。 */
function shown(r: Rig): { list: unknown; places: string[][] } | null {
  const { dialog } = r.getState();
  return dialog?.kind === 'cited' ? { list: dialog.list, places: [...dialog.places.values()].map((x) => x.map((place) => place.text)) } : null;
}

const updates = (r: Rig): number => r.main.log.filter((line) => line.startsWith('> updateArticle')).length;

describe('被引列表', () => {
  it('在哪儿引用的先取来，再打开；取的时候用户点了别的文章、开了别的对话框，就不再弹出来', async () => {
    const { r, sea, move } = await cited();
    const { main, actions, getState, store } = r;
    const gate = main.gateReply('getCitePlaces');
    const opening = actions.openCited({ articleId: sea });
    await gate.arrived;
    expect(getState().dialog).toBeNull();
    gate.release();
    await opening;
    expect(shown(r)).toEqual({
      list: { articleId: sea },
      places: [['找到一个贝壳，见（2022年12月5日）'], ['又去了（2022年12月5日）那片海。', '重读（《海边》）。']],
    });
    store.closeDialog();

    /** 取的时候 meanwhile，取来之后开着的是哪个对话框。 */
    const openWhile = async (meanwhile: () => unknown): Promise<string | undefined> => {
      const late = main.gateReply('getCitePlaces');
      const going = actions.openCited({ articleId: sea });
      await late.arrived;
      const other = meanwhile();
      late.release();
      await Promise.all([going, other]);
      const { dialog } = getState();
      store.closeDialog();
      return dialog?.kind;
    };
    expect(await openWhile(() => store.openDialog({ kind: 'about' }))).toBe('about');
    expect(await openWhile(() => actions.selectArticle(move))).toBeUndefined();
    expect(r.current()).toBe(move);
  });

  it('刚粘贴的引用还没来得及交给主进程：也列得出来', async () => {
    const { r, sea } = await cited();
    const { actions, controller } = r;
    actions.copyCitation();
    await actions.newArticle();
    typeText(controller, '刚写的');
    actions.pasteCitation();
    await actions.openCited({ articleId: sea });
    expect(shown(r)?.places[0]).toEqual(['刚写的（2022年12月5日）']);
  });

  it('开着的时候换了界面语言：里面引用显示的字也换过去，看的还是那一篇、那一年', async () => {
    const { r, sea } = await cited();
    await r.actions.openCited({ articleId: sea, year: 2024 });
    r.main.handlers.setLanguage!('en'); // 从菜单里换的：主进程先换，再通知界面
    await r.main.settle();
    expect(shown(r)).toMatchObject({ list: { articleId: sea, year: 2024 }, places: [['找到一个贝壳，见(Dec 5, 2022)'], expect.anything()] });
  });
});

describe('从被引列表跳过去，再返回', () => {
  it('打开的是引用它的那篇，点的那一处标着、光标在它后面；“返回”回到原来那篇，列表重新打开、停在刚才那一行', async () => {
    const { r, sea, year } = await cited();
    const { actions, getState } = r;
    const list = { articleId: sea, year: 2023, at: `${year}/1` };
    await actions.openCited({ articleId: sea, year: 2023 });
    const calls = updates(r);

    await actions.openFromCited(list, year, 1);
    expect(getState().dialog).toBeNull();
    expect(r.current()).toBe(year);
    expect(await marked(r)).toBe('重读');
    expect(getState().citeTrail).toEqual([{ articleId: sea, cited: list }]);

    await actions.citeBack();
    expect(r.current()).toBe(sea);
    expect(shown(r)?.list).toEqual(list);
    expect(getState().citeTrail).toEqual([]);

    // 换一处再去；这一趟把那处引用前面的字改了，回来时列表里写的是改过的
    await actions.openFromCited(list, year, 0);
    expect(await marked(r)).toBe('又去了');
    await r.main.settle();
    expect(updates(r)).toBe(calls); // 只是看，两篇都不算有改动
    expect(r.main.vault.isDirty).toBe(false);
    select(r, '又去了');
    typeText(r.controller, '再去');
    await actions.citeBack();
    expect(shown(r)?.places[1]?.[0]).toBe('再去（2022年12月5日）那片海。');
    // 有对话框开着，“返回”不动
    r.setState({ citeTrail: [{ articleId: year, pos: 1 }] });
    await actions.citeBack();
    expect(r.current()).toBe(sea);
  });

  it('列表里的第几处，跳过去就是第几处：引用在段落、列表、表格、题注、聊天记录里都一样', async () => {
    let sea = '';
    let many = '';
    const r = (rig = await bootRenderer((main, categoryId) => {
      sea = main.vault.createArticle({ categoryId, title: '海边', doc: paraDoc('浪很大') }, Date.now()).id;
      const other = main.vault.createArticle({ categoryId, title: '别的', doc: paraDoc('别的') }, Date.now()).id;
      const cell = (...content: DocJson[]): DocJson => ({ type: 'tableCell', content: [p(...content)] });
      many = main.vault.createArticle({
        categoryId,
        title: '很多处',
        doc: whole(
          p(text('一'), cite(sea), text('二'), cite(other), text('三'), cite(sea)),
          { type: 'orderedList', content: [{ type: 'listItem', content: [p(text('四'), cite(sea)), { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('五'), cite(sea))] }] }] }] },
          { type: 'figure', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell(text('六'), cite(sea)), cell(text('七'), cite(sea))] }] }, { type: 'caption', content: [text('八'), cite(sea)] }] },
          { type: 'figure', content: [{ type: 'chat', content: [{ type: 'chatName', content: [text('小林')] }, { type: 'chatMessage', content: [text('九'), cite(sea)] }] }, { type: 'caption' }] },
        ),
      }, Date.now()).id;
    }));
    const { api } = await import('../../src/renderer/src/api');
    const [places] = await api.getCitePlaces(sea, [many]);
    expect(places).toHaveLength(8);
    for (const [nth, place] of places!.entries()) {
      await r.actions.selectArticle(sea);
      await r.actions.openFromCited({ articleId: sea }, many, nth);
      expect(r.controller.getSnapshot().degraded).toBe(false);
      // 每一处前面紧挨着的那个字都不一样：列表里是哪个，标着的就是哪个
      expect((await marked(r))?.at(-1), `第 ${nth} 处`).toBe(place.text[place.range[0] - 1]);
    }
  });

  it('跳过去又顺着正文里的引用往前走：“返回”一步一步退回来，最后回到列表', async () => {
    const { r, sea, move } = await cited();
    const { actions, controller, getState } = r;
    const list = { articleId: sea, at: `${move}/0` };
    await actions.openFromCited(list, move, 0);
    const after = controller.editor.state.selection.from;
    await actions.followCitation({ target: sea, quote: null, before: '', after: '' }, after);
    expect(r.current()).toBe(sea);
    expect(getState().citeTrail).toEqual([{ articleId: sea, cited: list }, { articleId: move, pos: after }]);
    await actions.citeBack();
    expect(r.current()).toBe(move);
    expect(getState().dialog).toBeNull();
    await actions.citeBack();
    expect(r.current()).toBe(sea);
    expect(shown(r)?.list).toEqual(list);
  });

  it('打开的是被引的文章自己（从排名点进来的，它不在屏幕上）：不标什么，也能返回', async () => {
    const { r, sea, move } = await cited();
    await r.actions.selectArticle(move);
    await r.actions.openFromCited({ articleId: sea }, sea);
    expect(r.current()).toBe(sea);
    expect(await marked(r)).toBeNull();
    await r.actions.citeBack();
    expect(r.current()).toBe(move);
    expect(shown(r)?.list).toEqual({ articleId: sea });
  });

  it('原来屏幕上是一篇空白的新文章：它照旧被清掉，“返回”回到被引的那篇', async () => {
    const { r, sea, move } = await cited();
    const { actions, getState } = r;
    await actions.newArticle();
    const blank = r.current();
    const list = { articleId: sea };
    await actions.openFromCited(list, move, 0);
    expect(getState().articles.has(blank)).toBe(false);
    expect(getState().citeTrail).toEqual([{ articleId: sea, cited: list }]);
    await actions.citeBack();
    expect(r.current()).toBe(sea);
    expect(shown(r)?.list).toEqual(list);

    // 本来就什么都没开着，也一样
    r.store.closeDialog();
    await actions.selectArticle(null);
    await actions.openFromCited(list, move, 0);
    expect(getState().citeTrail).toEqual([{ articleId: sea, cited: list }]);
  });

  it('内容还在路上时用户自己点了别的文章：这次不算数——不记来路，也不标什么', async () => {
    const { r, sea, year, move } = await cited();
    const { main, actions, getState } = r;
    const gate = main.gateReply('getArticle');
    const going = actions.openFromCited({ articleId: sea }, year, 0);
    await gate.arrived;
    expect(r.current()).toBe(sea);
    const elsewhere = actions.selectArticle(move);
    gate.release();
    await Promise.all([going, elsewhere]);
    expect(r.current()).toBe(move);
    expect(await marked(r)).toBeNull();
    expect(getState().citeTrail).toEqual([]);
  });

  it('要去的文章不在列表现在显示的范围里：列表换到看得见它的地方', async () => {
    const { r, sea, move } = await cited();
    r.actions.setTimeSel({ kind: 'year', year: '2022' });
    await r.actions.openFromCited({ articleId: sea }, move, 0);
    expect(r.getState()).toMatchObject({ nav: { kind: 'all' }, timeSel: null });
  });
});

describe('有几篇引用它，跟着文章变', () => {
  const count = (r: Rig, id: string): number => citedCounts(r.getState().articles.values()).get(id) ?? 0;

  it('粘贴、删掉一处引用，撤销，进出回收站，放弃修改：马上跟着变，不用先保存', async () => {
    const { r, sea, move, gone } = await cited();
    const { main, actions, controller, getState } = r;
    expect(count(r, sea)).toBe(2);
    actions.copyCitation();
    await actions.newArticle();
    actions.pasteCitation();
    await main.settle();
    expect(count(r, sea)).toBe(3);
    // 同一篇里再引一处，还是一篇
    actions.pasteCitation();
    await main.settle();
    expect(count(r, sea)).toBe(3);
    controller.undo();
    controller.undo();
    await main.settle();
    expect(count(r, sea)).toBe(2);

    await actions.restoreArticle(gone);
    expect(count(r, sea)).toBe(3);
    await actions.trashArticle(move);
    expect(count(r, sea)).toBe(2);

    // 自己引用自己不算
    await actions.selectArticle(sea);
    caretIn(r, '浪很大', 3);
    actions.pasteCitation();
    await main.settle();
    expect(getState().articles.get(sea)?.cites).toEqual([]);
    expect(count(r, sea)).toBe(2);

    main.confirmAnswers.push(0);
    await actions.revertFile();
    expect(count(r, sea)).toBe(2);
    expect(citingOf(getState().articles.values(), sea).map((a) => a.title)).toEqual(['搬家', '一年后']);
  });
});

describe('永久删除', () => {
  it('还有文章引用着它：问的时候说一声有几篇；回收站里的不算。删掉之后，指着它的对话框和“返回”都没有了', async () => {
    const { r, sea, year, move, gone } = await cited();
    const { main, actions, getState } = r;
    const base = '这篇文章、它的批注和全部历史版本都会被删除。保存文件之后就无法恢复了。';
    await actions.trashArticle(sea);
    await actions.purgeArticle(sea);
    expect(main.confirms.at(-1)?.detail).toBe(`${base}\n\n还有 2 篇文章引用着它。删除之后，那些引用会显示成“引用的文章已不存在”。`);
    // 引用它的都进了回收站：就当没有谁引用它
    await actions.trashArticle(year);
    await actions.trashArticle(move);
    await actions.purgeArticle(sea);
    expect(main.confirms.at(-1)?.detail).toBe(base);

    await actions.restoreArticle(move);
    await actions.selectArticle(gone);
    await actions.openFromCited({ articleId: sea }, move, 0);
    expect(getState().citeTrail).toHaveLength(1);
    await actions.openCited({ articleId: sea });
    expect(shown(r)?.places).toHaveLength(1);
    main.confirmAnswers.push(0);
    await actions.purgeArticle(sea);
    expect(getState().articles.has(sea)).toBe(false);
    expect(getState().dialog).toBeNull();
    expect(getState().citeTrail).toEqual([]);
  });

  it('清空回收站：说一声其中有几篇还被外面的文章引用着；换成英文也一样', async () => {
    const { r, sea } = await cited();
    const { main, actions } = r;
    await actions.emptyTrash();
    expect(main.confirms.at(-1)?.detail).not.toContain('引用');
    await actions.trashArticle(sea);
    await actions.emptyTrash();
    expect(main.confirms.at(-1)?.message).toBe('清空回收站（共 2 篇）？');
    expect(main.confirms.at(-1)?.detail).toContain('\n\n其中 1 篇还被别的文章引用着。');
    await actions.chooseLanguage('en');
    await actions.emptyTrash();
    expect(main.confirms.at(-1)?.detail).toContain('\n\n1 of them is still cited by other entries.');
    await actions.purgeArticle(sea);
    expect(main.confirms.at(-1)?.detail).toContain('\n\n2 entries still cite it.');
  });

  it('提醒里说的“会显示成什么”，正是到时候显示的那几个字', () => {
    for (const { cite: shown, cited: m } of [zh, en]) {
      for (const n of [1, 2]) for (const text of [m.purgeWarning(n), m.emptyTrashWarning(n)]) expect(text).toContain(shown.missing);
    }
  });
});

it('菜单“被引排名…”：打开的是排名；有别的对话框开着时不动', async () => {
  const { r } = await cited();
  r.store.openDialog({ kind: 'about' });
  await r.actions.runCommand('showRanking');
  expect(r.getState().dialog).toEqual({ kind: 'about' });
  r.store.closeDialog();
  await r.actions.runCommand('showRanking');
  expect(r.getState().dialog).toEqual({ kind: 'ranking' });
});
