import { afterEach, expect, it } from 'vitest';
import { bootRenderer, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

it('测试台本身：启动、新建文章、打字、同步、切换、撤销历史都在', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  expect(getState().phase).toBe('workspace');
  expect(getState().currentId).toBeNull();

  await actions.newArticle();
  const a = rig.current();
  expect(controller.articleId).toBe(a);
  expect(controller.getSnapshot().editable).toBe(true);
  // 刚新建、什么都没写：不算有改动
  expect(getState().info?.dirty).toBe(false);
  expect(getState().articles.get(a)).toMatchObject({ isNew: true, dirty: false });

  typeText(controller, '第一句。');
  await main.settle();
  expect(main.text(a)).toBe('第一句。');
  expect(getState().articles.get(a)?.chars).toBe(4);
  expect(getState().info?.dirty).toBe(true);

  await actions.newArticle();
  const b = rig.current();
  expect(b).not.toBe(a);
  typeText(controller, '乙');
  await main.settle();

  await actions.selectArticle(a);
  expect(rig.screen()).toBe('第一句。');
  expect(controller.getSnapshot().canUndo).toBe(true); // 切回来，撤销历史还在
  controller.undo();
  await main.settle();
  expect(main.text(a)).toBe('');
  expect(main.reported).toEqual([]);
});
