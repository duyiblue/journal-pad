import { afterEach, expect, it } from 'vitest';
import { bootRenderer, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

it('对齐方式：默认两端对齐，选回默认就是“没设过”；左对齐单独记下；各段不一样时哪个按钮都不亮', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '第一段');
  controller.editor.commands.splitBlock();
  typeText(controller, '第二段');
  await main.settle();

  /** 主进程那份文档里各段的 textAlign。 */
  const stored = (): unknown[] => (main.vault.getDoc(a).content ?? []).map((p) => p.attrs?.textAlign ?? null);
  /** 工具栏上亮的那个对齐按钮。 */
  const shown = async () => {
    await Promise.resolve(); // 工具栏的状态在微任务里更新
    return controller.getSnapshot().align;
  };

  expect(stored()).toEqual([null, null]);
  expect(await shown()).toBe('justify');

  controller.setAlign('left'); // 光标在第二段
  await main.settle();
  expect(stored()).toEqual([null, 'left']);
  expect(await shown()).toBe('left');

  controller.editor.commands.selectAll();
  expect(await shown()).toBeNull(); // 一段两端对齐、一段左对齐

  controller.setAlign('justify');
  await main.settle();
  expect(stored()).toEqual([null, null]);
  expect(await shown()).toBe('justify');

  // ⇧⌘J 或粘贴进来的 "justify" 和没设过是一回事
  controller.editor.commands.setTextSelection(2);
  controller.editor.commands.setTextAlign('justify');
  await main.settle();
  expect(stored()).toEqual(['justify', null]);
  controller.editor.commands.selectAll();
  expect(await shown()).toBe('justify');

  controller.setAlign('center');
  await main.settle();
  expect(stored()).toEqual(['center', 'center']);
  expect(await shown()).toBe('center');

  // 再点一下亮着的按钮（null）：回到默认
  controller.setAlign(null);
  await main.settle();
  expect(stored()).toEqual([null, null]);
  expect(await shown()).toBe('justify');
  expect(main.reported).toEqual([]);
});
