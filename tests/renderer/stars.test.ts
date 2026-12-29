/**
 * 按星筛选文章。标星和打字、保存碰在一起的时候，在 save-race.test.ts；标星的那一格点起来怎样，在 tests/e2e/organize.e2e.ts；
 * 存进文件、崩溃恢复，在 tests/unit/stars.test.ts。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { buildCounts, matchesFilter } from '../../src/renderer/src/derive';
import type { ArticleMeta, Stars } from '../../src/shared/types';
import { bootRenderer, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 一个文件，里面的文章标题就是它有几颗星；两颗的那篇带着标签“学校”，另有一篇三颗的在回收站里。 */
async function boot(): Promise<Rig & { ids: Record<Stars, string>; tag: string }> {
  const ids = {} as Record<Stars, string>;
  let tag = '';
  rig = await bootRenderer((main, categoryId) => {
    tag = main.vault.addTag('学校', 1).id;
    for (const stars of [0, 1, 2, 3] as const) {
      ids[stars] = main.vault.createArticle({ categoryId, title: String(stars), tagIds: stars === 2 ? [tag] : [] }, 1 + stars).id;
      main.vault.setMeta(ids[stars], { stars });
    }
    const { id } = main.vault.createArticle({ categoryId, title: '删掉的' }, 9);
    main.vault.setMeta(id, { stars: 3 });
    main.vault.trash([id], 10);
  });
  return { ...rig, ids, tag };
}

/** 列表里现在列着哪几篇（标题）。 */
function listed({ actions, getState }: Rig): string {
  return [...getState().articles.values()].filter((a) => actions.currentFilterMatches(a.id)).map((a) => a.title).join();
}

describe('按星筛选', () => {
  it('选了几种，就是其中任意一种；和别的条件叠加。各有几篇：回收站里的不算', () => {
    const entry = (stars: Stars, more: Partial<ArticleMeta> = {}): ArticleMeta =>
      ({ id: `${stars}`, stars, tagIds: [], categoryId: 'c', noteCount: 0, deletedAt: null, inherent: '2026-12-08T08:00:00', ...more }) as ArticleMeta;
    const matches = (a: ArticleMeta, stars: Stars[], tagIds: string[] = []): boolean =>
      matchesFilter(a, { nav: { kind: 'all' }, tagIds, tagMode: 'all', stars, time: null });
    expect(([0, 1, 2, 3] as const).filter((n) => matches(entry(n), []))).toEqual([0, 1, 2, 3]);
    expect(([0, 1, 2, 3] as const).filter((n) => matches(entry(n), [3, 1]))).toEqual([1, 3]);
    expect(([0, 1, 2, 3] as const).filter((n) => matches(entry(n), [0]))).toEqual([0]);
    expect([matches(entry(3), [3], ['t']), matches(entry(3, { tagIds: ['t'] }), [3], ['t'])]).toEqual([false, true]);
    expect(buildCounts([entry(0), entry(3), entry(1), entry(3), entry(3, { deletedAt: 1 })]).byStars).toEqual([1, 1, 0, 2]);
  });

  it('点一下只看它，按着 ⌘ 点是加上，点亮着的是去掉；点“全部文章”、全部清除、进回收站都清掉，在回收站里选一种就到外面来', async () => {
    const r = await boot();
    const { actions, getState } = r;
    actions.toggleStarFilter(3, false);
    expect(listed(r)).toBe('3'); // 回收站里那篇三颗星的不在
    expect(actions.isNarrowed(getState())).toBe(true);
    actions.toggleStarFilter(2, true);
    expect(listed(r)).toBe('2,3');
    actions.toggleTagFilter(r.tag, false);
    expect(listed(r)).toBe('2');
    actions.toggleStarFilter(2, false);
    expect(listed(r)).toBe('');
    actions.toggleStarFilter(1, false);
    expect(getState().starFilter).toEqual([1]);

    for (const clear of [() => actions.showWhole('all'), () => actions.clearFilters()]) {
      actions.toggleStarFilter(0, false);
      clear();
      expect(listed(r)).toBe('0,1,2,3');
      expect(actions.isNarrowed(getState())).toBe(false);
    }
    actions.toggleStarFilter(1, false);
    actions.setNav({ kind: 'trash' });
    expect(listed(r)).toBe('删掉的');
    actions.toggleStarFilter(1, false);
    expect(getState().nav).toEqual({ kind: 'all' });
    expect(listed(r)).toBe('1');
  });

  it('在星的筛选下新建：新文章没有星，它看得见，别的条件留着；看的本来就是没有星的，筛选也留着', async () => {
    const r = await boot();
    const { actions, getState } = r;
    actions.toggleTagFilter(r.tag, false);
    actions.toggleStarFilter(3, false);
    await actions.newArticle();
    expect(getState().articles.get(r.current())).toMatchObject({ stars: 0, tagIds: [r.tag] });
    expect(getState()).toMatchObject({ starFilter: [], tagFilter: [r.tag] });
    expect(actions.currentFilterMatches(r.current())).toBe(true);

    actions.showWhole('all');
    actions.toggleStarFilter(0, false);
    actions.toggleStarFilter(1, true);
    await actions.newArticle();
    expect(getState().starFilter).toEqual([0, 1]);
    expect(actions.currentFilterMatches(r.current())).toBe(true);
  });

  it('从别处点过去的文章被星的筛选挡住了：换到看得见它的视图', async () => {
    const r = await boot();
    r.actions.toggleStarFilter(3, false);
    await r.actions.openFromStats(r.ids[3]);
    expect(r.getState().starFilter).toEqual([3]);
    await r.actions.openFromStats(r.ids[1]);
    expect(r.current()).toBe(r.ids[1]);
    expect(r.getState().starFilter).toEqual([]);
  });
});
