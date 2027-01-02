/**
 * 给文章勾标签。标签选择器点起来怎样，在 tests/e2e/organize.e2e.ts。
 */

import { afterEach, expect, it } from 'vitest';
import { bootRenderer, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

it('连着勾两个标签，前一个的回话还没到（主进程正忙）：两个都勾上；连着去掉也一样，点了两下的只算一下', async () => {
  let work = '';
  let travel = '';
  let id = '';
  rig = await bootRenderer((main, categoryId) => {
    work = main.vault.addTag('工作', 1).id;
    travel = main.vault.addTag('旅行', 2).id;
    id = main.vault.createArticle({ categoryId, title: '一篇' }, 3).id;
  });
  const { main, actions, getState } = rig;
  const tags = (): readonly string[] | undefined => getState().articles.get(id)?.tagIds;

  let gate = main.gateReply('setArticleMeta');
  void actions.setTag(id, work, true);
  await gate.arrived;
  const second = actions.setTag(id, travel, true); // 屏幕上“工作”还没打上勾
  gate.release();
  await second;
  expect(tags()).toEqual([work, travel]); // 以前：只剩“旅行”
  expect(main.vault.getMeta(id).tagIds).toEqual([work, travel]);

  gate = main.gateReply('setArticleMeta');
  void actions.setTag(id, work, false);
  await gate.arrived;
  void actions.setTag(id, work, false); // 那个 × 还在，又点了一下
  const last = actions.setTag(id, travel, false);
  gate.release();
  await last;
  expect(tags()).toEqual([]);
  expect(main.vault.getMeta(id).tagIds).toEqual([]);
  expect(main.log.filter((l) => l.startsWith('> setArticleMeta(')).length).toBe(4);
});
