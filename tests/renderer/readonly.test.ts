/**
 * 只读的文章——回收站里的，以及含有当前版本不认识的内容、为保护它而“降级只读”打开的——
 * 不管命令从哪里来（工具栏、菜单、快捷键），都不能被改动。
 */

import { afterEach, expect, it } from 'vitest';
import type { Command } from '../../src/shared/api';
import { bootRenderer, paraDoc, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const EDITING: Command[] = [
  'undo',
  'redo',
  'bold',
  'italic',
  'underline',
  'strike',
  'bulletList',
  'orderedList',
  'pasteFormat',
  'clearFormat',
  'pasteCitation',
];

it('回收站里的文章：撤销、格式等菜单命令一概不起作用', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '第一句。');
  controller.closeUndoGroup();
  typeText(controller, '第二句。');
  // 手里有一份取下来的格式（加粗），格式刷也一直拿着：进了回收站之后，哪条路都刷不上去
  controller.toggle('bold');
  controller.startPainter('sticky');
  controller.toggle('bold');
  // 手里还有一处复制好的引用：同样哪条路都粘贴不进去
  actions.copyCitation();
  await main.settle();
  await actions.trashArticle(a);
  await actions.openFromList(a); // 到回收站里看它
  expect(controller.articleId).toBe(a);
  expect(controller.getSnapshot().editable).toBe(false);
  const before = JSON.stringify(main.vault.getDoc(a));

  for (const cmd of EDITING) await actions.runCommand(cmd);
  controller.undo();
  controller.toggle('bulletList');
  controller.indent(1);
  controller.setAlign('center');
  controller.setFontSize(20);
  controller.setFontFamily('serif');
  controller.clearFormat();
  controller.editor.commands.selectAll();
  expect(controller.pasteFormat()).toBe('readonly');
  expect(controller.getSnapshot().heldCite).not.toBeNull();
  expect(controller.pasteCitation({ show: 'date', paren: true })).toBe('readonly');
  controller.setCiteStyle({ show: 'title', paren: false });
  expect(controller.painterPress()).toBe(false);
  controller.painterRelease();
  controller.startPainter('once');
  expect(controller.getSnapshot().painter).toBe('sticky'); // 只读时拿不起新的刷子；原来拿着的那把还在，等回到能改的文章再用
  expect(controller.replaceContent(paraDoc('换成别的'))).toBe(false);
  controller.find('第一句', {});
  expect(controller.replaceOne('改掉')).toBe(false);
  expect(controller.replaceEvery('改掉')).toBe(0);
  await main.settle();

  expect(JSON.stringify(main.vault.getDoc(a))).toBe(before);
  expect(rig.screen()).toBe('第一句。第二句。');
  expect(main.vault.getMeta(a).deletedAt).not.toBeNull();
  expect(getState().toasts.filter((t) => t.level !== 'info')).toEqual([]);

  // 还原之后又可以正常编辑和撤销
  await actions.restoreArticle(a);
  expect(controller.getSnapshot().editable).toBe(true);
  await actions.runCommand('undo');
  await main.settle();
  expect(main.text(a)).toBe('第一句。');
});

it('引用里的数据类型不对：整篇按“含未知内容”只读打开，原样留着；只是显示方式不认识的话不碍事', async () => {
  const ids: string[] = [];
  rig = await bootRenderer((main, category) => {
    const cite = (attrs: Record<string, unknown>): { type: string; attrs: Record<string, unknown> } => ({ type: 'citation', attrs });
    const base = { target: 'someone', quote: null, before: '', after: '', show: 'date', paren: true };
    for (const attrs of [{ ...base, target: 42 }, { ...base, quote: 7 }, { ...base, paren: 'yes' }]) {
      const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '见' }, cite(attrs)] }] };
      ids.push(main.vault.createArticle({ categoryId: category, title: '怪引用', doc }, Date.now()).id);
    }
    // 显示方式是这个版本没有的一种：这不碍事，按最基本的样子显示，照常可以编辑
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '见' }, cite({ ...base, show: 'weekday' })] }] };
    ids.push(main.vault.createArticle({ categoryId: category, title: '新样子', doc }, Date.now()).id);
  });
  const { main, actions, controller } = rig;
  for (const id of ids.slice(0, 3)) {
    await actions.selectArticle(id);
    expect(controller.getSnapshot()).toMatchObject({ articleId: id, degraded: true, editable: false });
    const before = JSON.stringify(main.vault.getDoc(id));
    for (const cmd of EDITING) await actions.runCommand(cmd);
    controller.editor.commands.selectAll();
    controller.setCiteStyle({ show: 'title' });
    await main.settle(60);
    expect(JSON.stringify(main.vault.getDoc(id))).toBe(before);
  }
  expect(main.vault.isDirty).toBe(false);

  const odd = ids[3]!;
  await actions.selectArticle(odd);
  expect(controller.getSnapshot()).toMatchObject({ degraded: false, editable: true });
  expect(rig.screen()).toBe('见（引用的文章已不存在）');
  typeText(controller, '！');
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(odd))).toContain('"show":"weekday"'); // 没动它，就原样留着
});

it('含未知内容、降级只读打开的文章：任何命令都不会把“清洗过”的内容写回去', async () => {
  let special = '';
  rig = await bootRenderer((main, category) => {
    // 一篇由更新的版本写下的文章：里面有当前版本不认识的节点
    special = main.vault.createArticle(
      {
        categoryId: category,
        title: '来自新版本',
        doc: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: '认识的段落' }] },
            { type: 'futureWidget', attrs: { payload: '不认识但很重要的数据' } },
          ],
        },
      },
      Date.now(),
    ).id;
  });
  const { main, actions, controller } = rig;
  await actions.selectArticle(special);
  expect(controller.getSnapshot()).toMatchObject({ degraded: true, editable: false });

  for (const cmd of EDITING) await actions.runCommand(cmd);
  controller.toggle('bold');
  controller.replaceContent(paraDoc('换成别的'));
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(special))).toContain('futureWidget');
  expect(main.vault.isDirty).toBe(false);

  // 标题不涉及正文，可以改；改标题不会连带把正文写回去
  actions.changeTitle('来自新版本（改了标题）');
  await main.settle();
  expect(main.vault.getMeta(special).title).toBe('来自新版本（改了标题）');
  expect(JSON.stringify(main.vault.getDoc(special))).toContain('futureWidget');

  // 用户明确选择“仍要编辑”之后，才按普通文章对待
  controller.forceEditable();
  typeText(controller, '动手改了');
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(special))).not.toContain('futureWidget');
  expect(main.text(special)).toContain('动手改了');
});
