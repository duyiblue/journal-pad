/**
 * “每天实际写了多少字”（Vault.writingLog）是从历史版本推算出来的：这里和一份朴素的账对照。
 */

import { expect, it } from 'vitest';
import { Vault } from '../../src/main/vault';
import { stampDay, toLocalStamp } from '../../src/shared/time';
import type { DocJson } from '../../src/shared/types';
import { doc, payloadOf, vaultOf } from './helpers';

const HOUR = 3600_000;
/** 2026 年 12 月某日几点（本地时间）。 */
const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime();
const body = (words: number): DocJson => doc('字'.repeat(words));
const save = (v: Vault, now: number): void => v.prepareSave(now, 'test').commit();

it('同一天里的几次合成净增减；没保存的也算；只算点名的文章', () => {
  const v = Vault.createEmpty(at(1, 8));
  const cat = v.addCategory('日记', at(1, 8)).id;
  const a = v.createArticle({ categoryId: cat, doc: body(100) }, at(1, 9)).id;
  save(v, at(1, 10));
  v.updateArticle(a, { doc: body(150) }, at(2, 9));
  save(v, at(2, 10));
  v.updateArticle(a, { doc: body(130) }, at(2, 20));
  save(v, at(2, 21));
  const b = v.createArticle({ categoryId: cat, doc: body(40) }, at(2, 22)).id;
  const draft = v.createArticle({ categoryId: cat }, at(2, 23)).id; // 空白草稿：什么都没写，不算动过笔
  v.updateArticle(a, { doc: body(90) }, at(3, 9));

  const day1 = { day: '2026-12-01', added: 100, removed: 0, entries: 1 };
  expect(v.writingLog([a, b, draft])).toEqual([
    day1,
    { day: '2026-12-02', added: 70, removed: 0, entries: 2 },
    { day: '2026-12-03', added: 0, removed: 40, entries: 1 },
  ]);
  expect(v.writingLog([b])).toEqual([{ day: '2026-12-02', added: 40, removed: 0, entries: 1 }]);

  // 只换类别、标签、日期不算动笔
  v.setMeta(b, { inherent: '2020-01-01T00:00:00' });
  expect(v.writingLog([b])).toEqual([{ day: '2026-12-02', added: 40, removed: 0, entries: 1 }]);

  // 放弃没保存的修改：那些字就没写过；永久删除的文章不在了
  v.revert();
  expect(v.writingLog([a, b])).toEqual([day1, { day: '2026-12-02', added: 30, removed: 0, entries: 1 }]);
  v.purge([a]);
  expect(v.writingLog([a])).toEqual([]);
});

it('随机写上一百天：旧版本自动精简之后，按天算出来的还是和当时记的账一样', () => {
  for (let seed = 1; seed <= 12; seed++) {
    let x = seed * 104729;
    const rnd = (n: number): number => Math.floor(((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32) * n);
    const start = new Date(2026, 6, 1, 8).getTime();
    let v = Vault.createEmpty(start);
    const cat = v.addCategory('日记', start).id;
    const size = new Map<string, number>();
    /** 朴素的账：哪天、哪篇，净增了多少。 */
    const book = new Map<string, Map<string, number>>();

    for (let d = 0; d < 100; d++) {
      const morning = start + d * 24 * HOUR;
      for (let hour = 0; hour < 12; hour += 2) {
        if (rnd(3) === 0) continue;
        const now = morning + hour * HOUR + rnd(HOUR);
        // 三次里有一次新写一篇，其余的改一篇旧的
        const old = size.size === 0 || rnd(3) === 0 ? null : [...size.keys()][rnd(size.size)]!;
        const was = old ? size.get(old)! : 0;
        const next = Math.max(1, was + rnd(300) - (old ? 150 : 0));
        const id = old ?? v.createArticle({ categoryId: cat, doc: body(next) }, now).id;
        if (old) v.updateArticle(old, { doc: body(next) }, now);
        size.set(id, next);
        const day = stampDay(toLocalStamp(now));
        const page = book.get(day) ?? new Map<string, number>();
        page.set(id, (page.get(id) ?? 0) + next - was);
        book.set(day, page);
        // 白天有时存有时不存，每天最后一定存一次；最后一天写的一直不存
        if (d < 99 && rnd(2) === 0) save(v, now + 1000);
      }
      if (d < 99) save(v, morning + 14 * HOUR);
    }

    const ids = [...size.keys()];
    const kept = ids.reduce((n, id) => n + v.getHistory(id).versions.length + 1, 0);
    expect(kept).toBeLessThan(ids.reduce((n, id) => n + v.getHistory(id).modified.length, 0)); // 确实精简过

    const expected = [...book].flatMap(([day, page]) => {
      const n = [...page.values()];
      const added = n.reduce((sum, k) => sum + Math.max(k, 0), 0);
      const removed = n.reduce((sum, k) => sum + Math.max(-k, 0), 0);
      return added || removed ? [{ day, added, removed }] : [];
    });
    const logged = (): unknown => v.writingLog(ids).flatMap(({ day, added, removed }) => (added || removed ? [{ day, added, removed }] : []));
    expect(logged(), `seed ${seed}`).toEqual(expected);
    expect(v.writingLog(ids).reduce((n, d) => n + d.added - d.removed, 0)).toBe([...size.values()].reduce((n, k) => n + k, 0));

    // 存进文件再打开，也一样
    const prepared = v.prepareSave(start + 100 * 24 * HOUR, 'test');
    const payload = payloadOf(prepared);
    prepared.commit();
    v = vaultOf(payload);
    expect(logged(), `seed ${seed}，重新打开`).toEqual(expected);
  }
});
