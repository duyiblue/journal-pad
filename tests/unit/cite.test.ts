/**
 * 引用的另一头，在主进程这边：一篇正文引用了哪些文章、在哪儿引的，以及 Vault 把它们放进元数据、列给界面看。
 * 数有几篇、每年几篇、排名，是界面做的（tests/renderer/cited.test.ts）。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { JournalPadError } from '../../src/shared/errors';
import { docCites, citePlaces } from '../../src/shared/cite';
import { setLang } from '../../src/shared/i18n';
import type { DocJson } from '../../src/shared/types';
import { parseJournal, Vault } from '../../src/main/vault';
import { doc, payloadOf, vaultOf } from './helpers';

afterEach(() => setLang('zh'));

const text = (s: string): DocJson => ({ type: 'text', text: s });
const cite = (target: string, show = 'date', paren = true): DocJson => ({ type: 'citation', attrs: { target, quote: null, before: '', after: '', show, paren } });
const p = (...content: DocJson[]): DocJson => ({ type: 'paragraph', attrs: { textAlign: 'justify' }, content });
const whole = (...content: DocJson[]): DocJson => ({ type: 'doc', content });

/** 两篇文章：“海边”有标题，另一篇没有。别的 id 都不存在。 */
const titles: Record<string, { title: string; inherent: string }> = {
  sea: { title: '海边', inherent: '2026-12-05T18:40:00' },
  plain: { title: '', inherent: '2025-01-31T08:00:00' },
};
const lookup = (id: string) => titles[id] ?? null;
/** 每一处写成“前面的字【引用】后面的字”。 */
const places = (d: DocJson, target = 'sea'): string[] =>
  citePlaces(d, target, lookup).map(({ text: s, range: [a, b] }) => `${s.slice(0, a)}【${s.slice(a, b)}】${s.slice(b)}`);

describe('一份正文里的引用', () => {
  it('引用在段落、列表、表格、题注、聊天记录里都找得到，按先后；引用了谁，每篇只记一次', () => {
    const everywhere = whole(
      p(text('正文里'), cite('sea')),
      { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('一')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(cite('plain'), text('在下级'))] }] }] }] },
      {
        type: 'figure',
        content: [
          { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(text('格子里'), cite('sea', 'title'))] }] }] },
          { type: 'caption', content: [text('题注里'), cite('gone')] },
        ],
      },
      { type: 'figure', content: [{ type: 'chat', content: [{ type: 'chatName', content: [text('小林')] }, { type: 'chatMessage', attrs: { side: 'me' }, content: [text('你看'), cite('sea', 'both', false)] }] }, { type: 'caption' }] },
    );
    expect(docCites(everywhere)).toEqual(['sea', 'plain', 'gone']);
    expect(places(everywhere)).toEqual(['正文里【（2026年12月5日）】', '格子里【（《海边》）】', '你看【《海边》（2026年12月5日）】']);
    expect(places(everywhere, 'plain')).toEqual(['【（2025年1月31日）】在下级']);
    expect(places(everywhere, 'gone')).toEqual(['题注里【（引用的文章已不存在）】']);
    expect(places(everywhere, 'nobody')).toEqual([]);
  });

  it('同一行里的别的引用也写成字；段内换行隔开的是两行；太长的截短，截掉的地方有省略号', () => {
    const line = whole(p(text('第一行'), { type: 'hardBreak' }, text('见'), cite('sea'), text('和'), cite('plain'), text('，还有'), cite('sea', 'title', false), { type: 'hardBreak' }, text('第三行')));
    expect(places(line)).toEqual(['见【（2026年12月5日）】和（2025年1月31日），还有《海边》', '见（2026年12月5日）和（2025年1月31日），还有【《海边》】']);

    const [long] = places(whole(p(text('前'.repeat(200)), cite('sea'), text('后'.repeat(500)))));
    expect(long).toMatch(/^…前{20,60}【（2026年12月5日）】后{100,200}…$/);
  });

  it('引用显示的字跟着界面语言', () => {
    setLang('en');
    expect(places(whole(p(text('See '), cite('sea', 'both'), text('.'))))).toEqual(['See 【(“海边”, Dec 5, 2026)】.']);
  });

  it('不认识的样子按日期显示；形状不对的节点略过，不报错', () => {
    const odd = whole(p(cite('sea', 'color'), { type: 'citation' }, { type: 'citation', attrs: { target: 7 } }), null as unknown as DocJson, { type: 'paragraph', content: 'x' as unknown as DocJson[] });
    expect(docCites(odd)).toEqual(['sea']);
    expect(places(odd)).toHaveLength(1);
  });
});

describe('Vault', () => {
  const T0 = Date.UTC(2026, 11, 8, 12);
  const start = () => {
    const v = Vault.createEmpty(T0);
    return { v, diary: v.addCategory('日记', T0).id };
  };
  const save = (v: Vault): Buffer => {
    const prepared = v.prepareSave(T0 + 9, 'test');
    const bytes = payloadOf(prepared);
    prepared.commit();
    return bytes;
  };

  it('元数据里有它引用了哪些文章：跟着正文变，保存、重新打开、崩溃恢复之后都一样；引用自己的不算', () => {
    const { v, diary } = start();
    const sea = v.createArticle({ categoryId: diary, title: '海边', doc: doc('浪很大') }, T0).id;
    const note = v.createArticle({ categoryId: diary, title: '读后感', doc: whole(p(cite(sea), text('、'), cite('gone'), cite(sea))) }, T0);
    expect(note.cites).toEqual([sea, 'gone']);
    expect(v.getMeta(sea).cites).toEqual([]);

    // 引用自己（这篇里前面说过的一句话）
    expect(v.updateArticle(sea, { doc: whole(p(text('浪很大'), cite(sea))) }, T0 + 1).cites).toEqual([]);

    const again = vaultOf(save(v));
    expect(again.listMetas().map((m) => m.cites)).toEqual([[], [sea, 'gone']]);

    // 还没保存的改动：元数据马上跟着变，崩溃之后恢复出来的也是
    expect(again.updateArticle(note.id, { doc: whole(p(text('不引了'))) }, T0 + 2).cites).toEqual([]);
    const third = again.createArticle({ categoryId: diary, doc: whole(p(cite(note.id))) }, T0 + 3);
    expect(third.cites).toEqual([note.id]);
    const fresh = vaultOf(payloadOf(v.prepareSave(T0 + 9, 'test')));
    fresh.applyJournal({ ...parseJournal(JSON.parse(JSON.stringify(again.exportJournal(T0 + 4)))), baseRev: fresh.rev }, T0 + 5);
    expect([fresh.getMeta(note.id).cites, fresh.getMeta(third.id).cites]).toEqual([[], [note.id]]);
    // 放弃修改：回到上次保存的样子
    again.revert();
    expect(again.getMeta(note.id).cites).toEqual([sea, 'gone']);
  });

  it('列出引用一篇文章的每一处：和问的那几篇一一对应，写的是文章现在的标题；已经不在了的文章是空的', () => {
    const { v, diary } = start();
    const sea = v.createArticle({ categoryId: diary, title: '海边', inherent: '2026-12-05T18:40:00' }, T0).id;
    const a = v.createArticle({ categoryId: diary, doc: whole(p(text('见'), cite(sea, 'title')), p(cite(sea))) }, T0).id;
    const b = v.createArticle({ categoryId: diary, doc: doc('没有引用') }, T0).id;
    v.updateArticle(sea, { title: '在海边的两天' }, T0 + 1);
    const found = v.citePlaces(sea, [b, a, 'nobody']);
    expect(found.map((list) => list.map((x) => x.text))).toEqual([[], ['见（《在海边的两天》）', '（2026年12月5日）'], []]);
    const [start0, end0] = found[1]![0]!.range;
    expect(found[1]![0]!.text.slice(start0, end0)).toBe('（《在海边的两天》）');
  });

  it('有一篇的正文读不出来：文件照样打得开，别的文章不受影响，只是打开那一篇时报错', () => {
    const { v, diary } = start();
    const sea = v.createArticle({ categoryId: diary, title: '海边', doc: doc('浪很大') }, T0).id;
    const broken = v.createArticle({ categoryId: diary, title: '坏的', doc: whole(p(cite(sea))) }, T0).id;
    const fine = v.createArticle({ categoryId: diary, title: '好的', doc: whole(p(cite(sea))) }, T0).id;
    const content = v.getState(broken).content as unknown as { jsonStr: string };
    content.jsonStr = content.jsonStr.slice(0, -1); // 少了最后一个括号：里面还看得到引用，却解析不了
    const again = vaultOf(save(v));
    expect(again.listMetas().map((m) => m.cites)).toEqual([[], [], [sea]]);
    expect(again.citePlaces(sea, [broken, fine]).map((x) => x.length)).toEqual([0, 1]);
    let code = '';
    try {
      again.getDoc(broken);
    } catch (err) {
      code = (err as JournalPadError).code;
    }
    expect(code).toBe('CORRUPT');
  });
});
