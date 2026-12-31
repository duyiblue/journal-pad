/**
 * 界面语言：第一次打开时先选语言；写到一半换语言不能碰到文章本身（内容、撤销历史、未保存标记、同步）；
 * 换过之后，界面发起的询问、提示和主进程报的错都用新的语言。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { bootRenderer, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 界面那一侧的 i18n（bootRenderer 重新加载过界面模块，要用和它们同一份）。 */
const rendererI18n = (): Promise<typeof import('../../src/shared/i18n')> => import('../../src/shared/i18n');

const updates = (r: Rig): number => r.main.log.filter((line) => line.startsWith('> updateArticle')).length;

describe('界面语言', () => {
  it('这台电脑上还没选过语言：先请用户选；选了之后记到主进程，界面换过去，语言选择页关掉', async () => {
    rig = await bootRenderer((main) => {
      main.language = null;
    });
    const { main, actions, getState } = rig;
    expect(getState().chooseLanguage).toBe(true);
    expect((await rendererI18n()).getLang()).toBe('zh'); // 选之前按系统语言显示

    await actions.chooseLanguage('en');
    expect(getState().chooseLanguage).toBe(false);
    expect(main.language).toBe('en');
    expect((await rendererI18n()).getLang()).toBe('en');
    expect(main.reported).toEqual([]);
  });

  it('别的窗口里选了语言（主进程发来 language 事件）：这个窗口的语言选择页也关掉', async () => {
    rig = await bootRenderer((main) => {
      main.language = null;
    });
    const { main, getState } = rig;
    expect(getState().chooseLanguage).toBe(true);
    main.emit('language', 'en');
    await main.settle(30);
    expect(getState().chooseLanguage).toBe(false);
    expect((await rendererI18n()).getLang()).toBe('en');
  });

  it('写到一半换语言：屏幕上的内容、标题、撤销历史、未保存标记都不受影响，也不多发一次同步', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('标题');
    typeText(controller, '第一句。');
    await main.settle();
    const before = updates(rig);
    expect(getState().info?.dirty).toBe(true);

    await actions.chooseLanguage('en');
    await main.settle();
    expect(updates(rig)).toBe(before);
    expect(getState().currentId).toBe(a);
    expect(controller.articleId).toBe(a);
    expect(rig.screen()).toBe('第一句。');
    expect(getState().titleDraft).toBe('标题');
    expect(getState().info?.dirty).toBe(true);

    // 换语言（重画占位提示的那一步）不占撤销：撤销一次，撤掉的正是刚打的字
    controller.undo();
    await main.settle();
    expect(rig.screen()).toBe('');
    expect(main.text(a)).toBe('');

    // 来回换几次也一样
    typeText(controller, 'again');
    await actions.chooseLanguage('zh');
    await actions.chooseLanguage('en');
    await main.settle();
    expect(main.text(a)).toBe('again');
    controller.undo();
    await main.settle();
    expect(main.text(a)).toBe('');
    expect(main.reported).toEqual([]);
  });

  it('换成英文之后，提示、询问和主进程报的错都是英文；换回来又是中文', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    typeText(rig.controller, 'text');
    await main.settle();

    await actions.chooseLanguage('en');
    await actions.trashArticle(a);
    expect(getState().toasts.at(-1)?.message).toBe('Moved to the Trash.');
    await actions.emptyTrash(); // 询问框没有预先给答案：按“取消”算
    expect(main.confirms.at(-1)).toMatchObject({ message: 'Empty the Trash (1 entry)?', buttons: ['Empty Trash', 'Cancel'], cancelId: 1 });
    expect(getState().articles.has(a)).toBe(true);

    // 主进程报的错（类别名为空）
    actions.promptNew('newCategory');
    const dialog = getState().dialog;
    expect(dialog?.kind === 'prompt' && dialog.text).toBe('newCategory');
    expect(await (dialog as Extract<typeof dialog, { kind: 'prompt' }>).submit('   ')).toBe('The category name can’t be empty');

    await actions.chooseLanguage('zh');
    await actions.emptyTrash();
    expect(main.confirms.at(-1)).toMatchObject({ message: '清空回收站（共 1 篇）？', buttons: ['清空回收站', '取消'] });
    expect(await (dialog as Extract<typeof dialog, { kind: 'prompt' }>).submit('   ')).toBe('类别名称不能为空');
  });
});
