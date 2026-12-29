/**
 * 批注在数据这一层的规则：它跟着文章走，要保存、能恢复、能搜到，但写它不算修改文章——
 * 修改时间、修改次数、历史版本、字数都不变。（批注怎样跟着正文走，在 tests/renderer/notes.test.ts。）
 */

import { describe, expect, it } from 'vitest';
import { searchVault } from '../../src/main/search';
import { PAYLOAD_HEAD_SIZE, PAYLOAD_VERSION } from '../../src/main/storage/codec';
import { parseJournal, Vault } from '../../src/main/vault';
import { NOTE_MAX_CHARS, type Note } from '../../src/shared/types';
import { elapsed } from '../../src/shared/time';
import { doc, payloadOf, vaultOf } from './helpers';

/** 2026 年 12 月某日几点（本地时间）。 */
const at = (day: number, hour = 12): number => new Date(2026, 11, day, hour).getTime();

const note = (id: string, text: string, when: number, quote: string | null = null): Note => ({
  id,
  text,
  createdAt: when,
  editedAt: when,
  passage: quote === null ? null : { quote, before: '', after: '', at: 0 },
});

/** 一个文件，里面一篇写于 12 月 1 日、已经保存过的文章。 */
function setup(): { v: Vault; id: string } {
  const v = Vault.createEmpty(at(1));
  const cat = v.addCategory('日记', at(1)).id;
  const id = v.createArticle({ categoryId: cat, title: '海边', doc: doc('听了一下午的海浪') }, at(1)).id;
  v.prepareSave(at(1), 'test').commit();
  return { v, id };
}

/** 保存，再从写下的内容重新打开。 */
function reopen(v: Vault, now: number): Vault {
  const prepared = v.prepareSave(now, 'test');
  const payload = payloadOf(prepared);
  prepared.commit();
  return vaultOf(payload);
}

describe('写批注不算修改文章', () => {
  it('修改时间、修改次数、历史版本、字数都不变；但它是没保存的改动，存进文件之后读得回来', () => {
    const { v, id } = setup();
    const before = v.getMeta(id);
    const notes = [note('a', '现在想起来，那天其实是告别。', at(20), '海浪'), note('b', 'So quiet', at(21))];
    const meta = v.updateArticle(id, { notes }, at(21));
    expect(meta).toEqual({ ...before, dirty: true, noteCount: 2, noteWords: 16 });
    expect(v.isDirty).toBe(true);

    const again = reopen(v, at(21));
    expect(v.isDirty).toBe(false);
    expect(again.getNotes(id)).toEqual(notes);
    expect(again.getMeta(id)).toEqual({ ...before, noteCount: 2, noteWords: 16 });
    expect(again.getHistory(id)).toMatchObject({ modified: [at(1)], versions: [] });
  });

  it('和正文一起改：改正文照样记一次修改、留一个旧版本；批注不属于哪一个版本', () => {
    const { v, id } = setup();
    v.updateArticle(id, { notes: [note('a', '旧的想法', at(2))] }, at(2));
    v.prepareSave(at(2), 'test').commit();
    v.updateArticle(id, { doc: doc('听了一整天的海浪'), notes: [note('a', '旧的想法', at(2)), note('b', '新的想法', at(3))] }, at(3));
    v.prepareSave(at(3), 'test').commit();
    expect(v.getMeta(id)).toMatchObject({ editedAt: at(3), modifiedCount: 2, versionCount: 1, noteCount: 2 });
    expect(v.getVersionDoc(id, v.getHistory(id).versions[0]!.t).doc).toEqual(doc('听了一下午的海浪'));
    // 恢复旧版本换的是正文，批注还在
    v.updateArticle(id, { doc: doc('听了一下午的海浪') }, at(4));
    expect(v.getNotes(id).map((n) => n.text)).toEqual(['旧的想法', '新的想法']);
  });

  it('改回原来的样子，“有改动”自己消失；放弃修改，批注跟着回到上次保存的样子', () => {
    const { v, id } = setup();
    const notes = [note('a', '想法', at(2), '海浪')];
    v.updateArticle(id, { notes }, at(2));
    v.updateArticle(id, { notes: [] }, at(3));
    expect(v.isDirty).toBe(false);
    v.updateArticle(id, { notes }, at(3));
    v.prepareSave(at(3), 'test').commit();
    v.updateArticle(id, { notes: [{ ...notes[0]!, text: '改了' }] }, at(4));
    expect(v.getMeta(id).dirty).toBe(true);
    v.updateArticle(id, { notes: structuredClone(notes) }, at(5));
    expect(v.getMeta(id).dirty).toBe(false);
    v.updateArticle(id, { notes: [] }, at(6));
    v.revert();
    expect(v.getNotes(id)).toEqual(notes);
  });

  it('误打了几个字又改回去：写过批注也好，中间存过一次盘也好，正文没有变就是没有修改过', () => {
    const { v, id } = setup();
    const before = v.getMeta(id);
    const original = v.getDoc(id);
    v.updateArticle(id, { notes: [note('a', '想法', at(20))] }, at(20));
    v.updateArticle(id, { doc: doc('误打的') }, at(21));
    expect(v.getMeta(id).editedAt).toBe(at(21));
    v.updateArticle(id, { doc: original }, at(22));
    expect(v.getMeta(id)).toMatchObject({ dirty: true, editedAt: before.editedAt });

    v.updateArticle(id, { doc: doc('又误打的') }, at(23));
    const prepared = v.prepareSave(at(23), 'test');
    v.updateArticle(id, { doc: original }, at(24)); // 写盘期间
    prepared.commit();
    v.updateArticle(id, { doc: doc('又误打的'), notes: [] }, at(25));
    expect(v.getMeta(id)).toMatchObject({ dirty: true, editedAt: at(23) });
  });

  it('只写了批注的新文章不是空白草稿：不会在离开时清掉，也存得进文件；把批注删了也还是一篇普通文章', () => {
    const { v } = setup();
    const id = v.createArticle({ categoryId: v.categories[0]!.id }, at(2)).id;
    expect(v.isBlankDraft(id)).toBe(true);
    v.updateArticle(id, { notes: [note('a', '该写点什么', at(2))] }, at(2));
    expect(v.discardBlankDrafts([id])).toEqual([]);
    expect(reopen(v, at(2)).getNotes(id)).toHaveLength(1);
    v.updateArticle(id, { notes: [] }, at(3));
    expect(v.isBlankDraft(id)).toBe(false);
  });

  it('进回收站再还原，批注都在；永久删除，一起没有', () => {
    const { v, id } = setup();
    v.updateArticle(id, { notes: [note('a', '想法', at(2))] }, at(2));
    v.trash([id], at(3));
    expect(v.getNotes(id)).toHaveLength(1);
    v.restore([id]);
    expect(v.getNotes(id)).toHaveLength(1);
    v.trash([id], at(3));
    v.purgeTrashed([id]);
    expect(reopen(v, at(4)).articleCount).toBe(0);
  });

  it('不合法的批注一条都不收，原来的不动', () => {
    const { v, id } = setup();
    const good = note('a', '想法', at(2), '海浪');
    v.updateArticle(id, { notes: [good] }, at(2));
    const bad: unknown[] = [
      'x',
      [null],
      [{ ...good, id: '有空格 的' }],
      [good, good],
      [{ ...good, text: '  \n ' }],
      [{ ...good, text: '长'.repeat(NOTE_MAX_CHARS + 1) }],
      [{ ...good, createdAt: -1 }],
      [{ ...good, passage: undefined }],
      [{ ...good, passage: { ...good.passage, quote: '' } }],
      [{ ...good, passage: { ...good.passage, at: 1.5 } }],
    ];
    for (const notes of bad) expect(() => v.updateArticle(id, { notes: notes as Note[] }, at(3)), JSON.stringify(notes)?.slice(0, 60)).toThrow('批注内容不合法');
    expect(v.getNotes(id)).toEqual([good]);
  });
});

describe('崩溃恢复', () => {
  it('只写了批注、还没保存就崩溃：恢复回来一条不少；已经存进文件的，不再提示恢复', () => {
    const { v, id } = setup();
    const file = payloadOf(v.savedContent('test'));
    const notes = [note('a', '想法', at(2), '海浪'), note('b', '整篇的', at(3))];
    v.updateArticle(id, { notes }, at(3));
    const journal = parseJournal(JSON.parse(JSON.stringify(v.exportJournal(at(3)))));
    expect(journal.articles[0]!.doc).toBeUndefined(); // 正文没变，不用再记一遍

    const after = vaultOf(file);
    expect(after.journalIsNoop(journal)).toBe(false);
    after.applyJournal(journal, at(4));
    expect(after.getNotes(id)).toEqual(notes);
    expect(after.getMeta(id)).toMatchObject({ dirty: true, editedAt: at(1), noteCount: 2 });
    expect(reopen(after, at(4)).journalIsNoop(journal)).toBe(true);
  });

  it('保存过的批注后来删光了，还没保存就崩溃：恢复之后也是没有', () => {
    const { v, id } = setup();
    v.updateArticle(id, { notes: [note('a', '想法', at(2))] }, at(2));
    const prepared = v.prepareSave(at(2), 'test');
    const file = payloadOf(prepared);
    prepared.commit();
    v.updateArticle(id, { notes: [] }, at(3));
    const after = vaultOf(file);
    after.applyJournal(parseJournal(JSON.parse(JSON.stringify(v.exportJournal(at(3))))), at(4));
    expect(after.getNotes(id)).toEqual([]);
    expect(after.isDirty).toBe(true);
  });
});

describe('文件格式', () => {
  /** 把一份 payload 的版本号改成 version（索引里的 v 和开头的版本号一起改）。 */
  const asVersion = (payload: Buffer, version: number): Buffer => {
    const out = Buffer.from(payload);
    out.writeUInt32BE(version, 4);
    const v = out.indexOf(`"v":${PAYLOAD_VERSION}`, PAYLOAD_HEAD_SIZE);
    out.write(`"v":${version}`, v);
    return out;
  };

  it('早先版本（3 还没有批注，5 还没有星）的文件照样打得开，存过之后就是现在的版本；更早、更新的都不认', () => {
    const { v, id } = setup();
    const payload = payloadOf(v.savedContent('test'));
    for (const version of [3, 4, 5]) {
      const old = vaultOf(asVersion(payload, version));
      expect(old.getNotes(id)).toEqual([]);
      expect(old.getMeta(id)).toEqual(v.getMeta(id));
      expect(reopen(old, at(2)).getMeta(id)).toEqual(v.getMeta(id));
    }
    expect(() => vaultOf(asVersion(payload, 2))).toThrow('文件内容版本无法识别');
    expect(() => vaultOf(asVersion(payload, PAYLOAD_VERSION + 1))).toThrow('更新版本');
  });

  it('索引里的批注不合法，就不打开，并说明是哪里不对', () => {
    const { v, id } = setup();
    v.updateArticle(id, { notes: [note('a', '想法', at(2), '海浪')] }, at(2));
    const payload = payloadOf(v.prepareSave(at(2), 'test'));
    const broken = Buffer.from(payload.toString('latin1').replace('"at":0}', '"at":-}'), 'latin1');
    expect(() => vaultOf(broken)).toThrow('文件索引无法解析');
    const wrong = Buffer.from(payload.toString('latin1').replace('"at":0}', '"xt":0}'), 'latin1');
    expect(() => vaultOf(wrong)).toThrow('文章的批注');
  });
});

describe('字数和检索', () => {
  it('“每天实际写了多少字”算上批注，算在写它的那天；后来改过也不挪', () => {
    const { v, id } = setup();
    v.updateArticle(id, { doc: doc('听了一下午') }, at(2)); // 8 字删成 5 字
    v.updateArticle(id, { notes: [note('a', '十个字的一条批注呀。', at(2)), { ...note('b', '五个字的话', at(4)), editedAt: at(9) }] }, at(9));
    expect(v.writingLog([id])).toEqual([
      { day: '2026-12-01', added: 8, removed: 0, entries: 1 },
      { day: '2026-12-02', added: 10, removed: 3, entries: 1 },
      { day: '2026-12-04', added: 5, removed: 0, entries: 1 },
    ]);
  });

  it('搜得到批注：正文里没有的，摘要取自批注；正文和批注各数各的', () => {
    const { v, id } = setup();
    v.updateArticle(id, { notes: [note('a', '那天其实是告别。告别得很安静。', at(2)), note('b', '海浪还在，告别也还在。', at(3))] }, at(3));
    const search = (query: string) => searchVault(v, { query, options: {} }).hits;
    expect(search('告别')).toEqual([{ id, titleRanges: [], count: 0, noteCount: 3, snippet: { text: '那天其实是告别。告别得很安静。', range: [5, 7] } }]);
    expect(search('海浪')).toMatchObject([{ count: 1, noteCount: 1, snippet: { text: '听了一下午的海浪' } }]);
    expect(search('海边')).toMatchObject([{ count: 0, noteCount: 0, snippet: null }]); // 只有标题里有
    expect(search('没有的')).toEqual([]);
    // 一条批注的末尾和下一条的开头接起来不算
    expect(search('安静。\n海浪')).toEqual([]);
  });

  it('隔了多久：满一个月按年、月算，不满的按天算；同一天是 0 天，倒过来的没有', () => {
    const gap = (from: string, to: string): string => {
      const e = elapsed(`${from}T23:00:00`, `${to}T01:00:00`);
      return e ? `${e.years}/${e.months}/${e.days}` : '-';
    };
    expect(gap('2026-12-05', '2026-12-05')).toBe('0/0/0');
    expect(gap('2026-12-05', '2026-12-06')).toBe('0/0/1');
    expect(gap('2026-02-27', '2026-03-01')).toBe('0/0/2');
    expect(gap('2024-02-27', '2024-03-01')).toBe('0/0/3');
    expect(gap('2026-01-31', '2026-02-28')).toBe('0/0/28');
    expect(gap('2026-01-31', '2026-03-01')).toBe('0/1/0');
    expect(gap('2023-09-16', '2026-12-24')).toBe('3/3/0');
    expect(gap('2023-12-25', '2026-12-24')).toBe('2/11/0');
    expect(gap('2023-12-24', '2026-12-24')).toBe('3/0/0');
    expect(gap('2026-12-06', '2026-12-05')).toBe('-');
  });
});
