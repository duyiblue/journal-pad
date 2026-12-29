/**
 * 星在数据这一层的规则：一篇文章 0 到 3 颗，新文章没有星。和类别、标签一样跟着文章走：要保存、能恢复，但标星不算修改文章。
 * （标星的那一格、怎样按星筛选，在 tests/renderer/stars.test.ts 和 tests/e2e/organize.e2e.ts。）
 */

import { describe, expect, it } from 'vitest';
import { decodePayload } from '../../src/main/storage/codec';
import { parseJournal, Vault } from '../../src/main/vault';
import type { Stars } from '../../src/shared/types';
import { doc, payloadOf, vaultOf } from './helpers';

const T0 = Date.UTC(2026, 11, 1, 12);

/** 一个文件，里面一篇已经保存过的文章，还没有星。 */
function setup(): { v: Vault; id: string } {
  const v = Vault.createEmpty(T0);
  const cat = v.addCategory('日记', T0).id;
  const id = v.createArticle({ categoryId: cat, title: '海边', doc: doc('听了一下午的海浪') }, T0).id;
  v.prepareSave(T0, 'test').commit();
  return { v, id };
}

/** 保存，返回写进文件的内容。 */
function save(v: Vault, now: number): Buffer {
  const prepared = v.prepareSave(now, 'test');
  const payload = payloadOf(prepared);
  prepared.commit();
  return payload;
}

const journalOf = (v: Vault): unknown => JSON.parse(JSON.stringify(v.exportJournal(T0 + 9)));

describe('标星', () => {
  it('新文章没有星；标上之后是没保存的改动，存进文件读得回来；修改时间、修改次数、历史版本都不变', () => {
    const { v, id } = setup();
    const before = v.getMeta(id);
    expect(before.stars).toBe(0);
    for (const stars of [3, 1, 2] as const) expect(v.setMeta(id, { stars })).toEqual({ ...before, stars, dirty: true });

    const again = vaultOf(save(v, T0 + 5));
    expect(v.isDirty).toBe(false);
    expect(again.getMeta(id)).toEqual({ ...before, stars: 2 });
    expect(again.getHistory(id)).toMatchObject({ modified: [T0], versions: [] });
  });

  it('改回原来的几颗，“有改动”自己消失；放弃修改，回到上次保存的几颗；改正文、进出回收站都不动它', () => {
    const { v, id } = setup();
    v.setMeta(id, { stars: 3 });
    v.setMeta(id, { stars: 0 });
    expect(v.isDirty).toBe(false);
    v.setMeta(id, { stars: 3 });
    save(v, T0 + 1);
    v.setMeta(id, { stars: 1 });
    v.revert();
    expect(v.getMeta(id)).toMatchObject({ stars: 3, dirty: false });
    v.updateArticle(id, { doc: doc('改了') }, T0 + 2);
    v.trash([id], T0 + 3);
    v.restore([id]);
    expect(v.getMeta(id).stars).toBe(3);
  });

  it('什么都没写、只标了星的新文章不是空白草稿：离开时不会清掉', () => {
    const { v } = setup();
    const id = v.createArticle({ categoryId: v.categories[0]!.id }, T0).id;
    v.setMeta(id, { stars: 1 });
    expect(v.discardBlankDrafts([id])).toEqual([]);
    expect(vaultOf(save(v, T0 + 1)).getMeta(id).stars).toBe(1);
  });

  it('只收 0 到 3 的整数，别的不收，原来的不动', () => {
    const { v, id } = setup();
    v.setMeta(id, { stars: 2 });
    for (const bad of [-1, 4, 1.5, Number.NaN, '2', true, null, [1]]) {
      expect(() => v.setMeta(id, { stars: bad as Stars }), String(bad)).toThrow('星的数量不合法');
    }
    expect(v.getMeta(id).stars).toBe(2);
  });
});

describe('崩溃恢复', () => {
  it('标上、去掉都还没保存就崩溃：恢复之后就是崩溃前的几颗；已经存进文件的，不再提示恢复', () => {
    const { v, id } = setup();
    for (const stars of [2, 0] as const) {
      const file = payloadOf(v.savedContent('test'));
      v.setMeta(id, { stars });
      const journal = parseJournal(journalOf(v));
      const after = vaultOf(file);
      expect(after.journalIsNoop(journal)).toBe(false);
      after.applyJournal(journal, T0 + 10);
      expect(after.getMeta(id)).toMatchObject({ stars, dirty: true, editedAt: T0 });
      expect(vaultOf(save(v, T0 + 11)).journalIsNoop(journal)).toBe(true);
    }
  });

  it('恢复日志里的星不合法，就不用这份日志', () => {
    const { v, id } = setup();
    v.setMeta(id, { stars: 2 });
    const journal = journalOf(v) as { articles: { stars: unknown }[] };
    journal.articles[0]!.stars = 7;
    expect(() => parseJournal(journal)).toThrow('恢复数据不合法');
  });
});

describe('文件格式', () => {
  it('没有星的文章不写这一项；数目不合法的文件不打开，并说明是哪里不对', () => {
    const { v, id } = setup();
    const starsIn = (payload: Buffer): unknown[] => decodePayload(payload, 0).index.articles.map((a) => ('stars' in a ? a.stars : '没有写'));
    expect(starsIn(save(v, T0 + 1))).toEqual(['没有写']);
    v.setMeta(id, { stars: 3 });
    const payload = save(v, T0 + 2);
    expect(starsIn(payload)).toEqual([3]);
    const broken = Buffer.from(payload.toString('latin1').replace('"stars":3', '"stars":4'), 'latin1');
    expect(() => vaultOf(broken)).toThrow('文章的星');
  });
});
