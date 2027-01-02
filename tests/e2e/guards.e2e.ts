/**
 * “不该发生的事确实不会发生”：对话框后面的页面碰不到、只读的文章改不动、
 * 撤销、全选不会串到别处、输入法的按键不被抢、同步失败不会被说成“已保存”……
 */

import { expect, test, type Locator } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  answerPrompt,
  clickMenu,
  clickWindowClose,
  createFile,
  doc,
  dragOver,
  launch,
  MOD,
  openFile,
  save,
  sendCommand,
  windowCount,
  writeArticle,
  writePng,
  type Running,
} from './helpers';

let r: Running;
let r2: Running | undefined;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(async () => {
  await r2?.cleanup();
  r2 = undefined;
  await r?.cleanup();
});

const row = (run: Running, title: string | RegExp) => run.page.getByTestId('article-row').filter({ hasText: title });
/** 焦点现在是不是在对话框里面。 */
const focusInModal = (run: Running): Promise<boolean> => run.page.evaluate(() => !!document.activeElement?.closest('.modal'));
/** 点对话框外面：侧边栏最左边，哪个对话框都盖不到。 */
const clickOutside = (run: Running): Promise<void> => run.page.mouse.click(10, 300);
/** 输入法组词 / 选词期间，浏览器内核发出来的按键事件就是这个样子。 */
const imeKey = (run: Running, testId: string, key: string): Promise<void> =>
  run.page.evaluate(
    ([id, k]) => {
      const el = document.querySelector(`[data-testid="${id}"]`)!;
      el.dispatchEvent(new KeyboardEvent('keydown', { key: k, keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
    },
    [testId, key] as const,
  );

/**
 * 让“写文稿文件”的最后一步（改名覆盖）慢下来，或者干脆失败——真实情况：文件很大、磁盘很慢、磁盘满了。
 * 和“让保存的回话晚到”不同：这时保存已经在主进程的队列里，正在写盘。ms 为 0 表示恢复正常。
 */
async function slowWrites(run: Running, ms: number, fail = false): Promise<void> {
  await run.app.evaluate(
    (_electron, opts) => {
      const g = globalThis as unknown as { __jpSlowWrite?: { ms: number; fail: boolean }; __jpSlowWriteOn?: boolean };
      g.__jpSlowWrite = opts;
      if (g.__jpSlowWriteOn) return;
      g.__jpSlowWriteOn = true;
      const fsp = process.mainModule!.require('node:fs/promises') as typeof import('node:fs/promises');
      const realRename = fsp.rename;
      fsp.rename = (async (from: Parameters<typeof realRename>[0], to: Parameters<typeof realRename>[1]) => {
        const now = g.__jpSlowWrite;
        const name = String(to);
        // 只管文稿本身，不管每天的备份（它们的名字是日期）
        if (now && now.ms > 0 && name.endsWith('.jp') && !/\d{4}-\d{2}-\d{2}\.jp$/.test(name)) {
          await new Promise((res) => setTimeout(res, now.ms));
          if (now.fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        }
        return realRename(from, to);
      }) as typeof realRename;
    },
    { ms, fail },
  );
}

// ---------------------------------------------------------------------------
// 对话框
// ---------------------------------------------------------------------------

test('对话框开着时：键盘输入不会落到后面的文章里，Tab 只在对话框里转，关掉后焦点回到原处', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '正文');
  await expect(doc(r)).toBeFocused();

  await sendCommand(r, 'help'); // 帮助 › 使用说明（光标原本在正文里）
  await expect(page.getByTestId('dlg-help')).toBeVisible();
  expect(await focusInModal(r)).toBe(true);
  await page.keyboard.type('对话框开着时敲的字');
  await page.keyboard.press('Space');
  await expect(doc(r)).toHaveText('正文');
  // 后面的页面点不到、也 Tab 不到
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press(i % 3 === 2 ? 'Shift+Tab' : 'Tab');
    expect(await focusInModal(r)).toBe(true);
  }
  expect(await page.evaluate(() => (document.querySelector('.app-main') as HTMLElement).inert)).toBe(true);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dlg-help')).toHaveCount(0);
  await expect(doc(r)).toBeFocused(); // 焦点回到正文，可以接着写
  await page.keyboard.type('，接着写');
  await expect(doc(r)).toHaveText('正文，接着写');
  await page.waitForTimeout(500);
  await expect(doc(r)).toHaveText('正文，接着写');

  // 多层对话框（管理 → 新建类别 → 回到管理）：始终困在对话框里，全部关掉后焦点才还回去
  await sendCommand(r, 'manage');
  await expect(page.getByTestId('dlg-manage')).toBeVisible();
  await page.getByTestId('dlg-manage').getByRole('button', { name: '新建类别' }).click();
  await expect(page.getByTestId('prompt-input')).toBeFocused();
  await page.keyboard.type('随感');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('dlg-manage')).toBeVisible();
  expect(await focusInModal(r)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dlg-manage')).toHaveCount(0);
  await expect(doc(r)).toBeFocused();
  await expect(doc(r)).toHaveText('正文，接着写');
});

test('点对话框外面：关了不会丢什么的就关掉；填好了才提交的、要做决定的不动，填到一半的字还在', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '正文');

  for (const [id, open] of [
    ['dlg-help', () => sendCommand(r, 'help')],
    ['dlg-about', () => sendCommand(r, 'about')],
    ['dlg-history', () => page.getByTestId('open-history').click()],
    ['dlg-manage', () => page.getByTestId('nav-manage').click()],
    [
      'dlg-defaults',
      async () => {
        await page.getByTestId('tb-font').click();
        await page.getByTestId('font-menu').getByRole('button').last().click();
      },
    ],
  ] as const) {
    await open();
    await expect(page.getByTestId(id), id).toBeVisible();
    await clickOutside(r);
    await expect(page.getByTestId(id), id).toHaveCount(0);
  }

  for (const [id, open] of [
    ['dlg-change-pw', () => sendCommand(r, 'changePassword')],
    ['dlg-time-range', () => page.getByTitle('自定义时间范围').click()],
    [
      'dlg-delete-category',
      async () => {
        await page.getByTestId('nav-manage').click();
        await page.getByTestId('dlg-manage').getByTitle('删除').first().click();
      },
    ],
  ] as const) {
    await open();
    await expect(page.getByTestId(id), id).toBeVisible();
    await clickOutside(r);
    await expect(page.getByTestId(id), id).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(id), id).toHaveCount(0);
  }
  await page.getByTestId('add-category').click();
  await page.getByTestId('prompt-input').fill('填到一半');
  await clickOutside(r);
  await expect(page.getByTestId('prompt-input')).toHaveValue('填到一半');
});

test('管理类别：正在改名时点对话框外面，只是结束改名；没改成的话，看得到原因', async () => {
  const { page } = r;
  for (const name of ['日记', '随感']) {
    await page.getByTestId('add-category').click();
    await answerPrompt(r, name);
  }
  await page.getByTestId('nav-manage').click();
  const dialog = page.getByTestId('dlg-manage');
  const input = dialog.locator('.manage-edit input');

  await dialog.getByTitle('重命名').first().click();
  await input.fill('随感'); // 重名
  await clickOutside(r);
  await expect(dialog.locator('.manage-edit .form-error')).toBeVisible();
  await input.fill('日志');
  await clickOutside(r);
  await expect(dialog.locator('.manage-name')).toHaveText(['日志', '随感']);
  // 没有在改名了：再点一下就关掉
  await clickOutside(r);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('nav-category-日志')).toBeVisible();
});

test('历史版本对话框开着时，方向键切换不了后面的文章；“恢复”只会恢复这一篇', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的第一版');
  await save(r);
  await page.keyboard.type('，后来又改了');
  await save(r);
  await writeArticle(r, '乙', '乙的重要内容，尚未保存');

  await row(r, /^甲/).click(); // 点列表：焦点留在这一行上
  await expect(doc(r)).toHaveText('甲的第一版，后来又改了');
  await sendCommand(r, 'showHistory');
  await expect(page.getByTestId('dlg-history')).toBeVisible();
  expect(await focusInModal(r)).toBe(true);

  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  await expect(page.locator('[data-testid="article-row"].active .row-title-text')).toHaveText('甲');
  await expect(doc(r)).toHaveText('甲的第一版，后来又改了');

  await page.locator('.history-item[data-kind="version"]').first().click();
  await page.getByTestId('history-restore').click();
  await expect(page.getByTestId('dlg-history')).toHaveCount(0);
  await expect(doc(r)).toHaveText('甲的第一版');
  await expect(page.getByTestId('title-input')).toHaveValue('甲');

  await row(r, /^乙/).click();
  await expect(doc(r)).toHaveText('乙的重要内容，尚未保存');
  await expect(page.getByTestId('title-input')).toHaveValue('乙');
});

test('有待恢复的内容时：“恢复”对话框绕不过去，也不会被别的对话框顶掉', async () => {
  const { page } = r;
  await writeArticle(r, '崩溃前', '已保存。');
  await save(r);
  await page.keyboard.type('没保存的一句。');
  await page.waitForTimeout(2500);
  await r.kill();

  r2 = await launch({ dir: r.dir });
  const p2 = r2.page;
  await openFile(r2);
  await expect(p2.getByTestId('dlg-recovery')).toBeVisible();
  expect(await focusInModal(r2)).toBe(true);
  // 以前：Tab、Tab、回车能按到后面侧边栏的“新建类别”，它的对话框把“恢复”顶掉，再按 Esc 就只剩一个锁死的工作区
  for (let i = 0; i < 10; i++) {
    await p2.keyboard.press('Tab');
    expect(await focusInModal(r2)).toBe(true);
  }
  await p2.keyboard.press('Escape');
  await expect(p2.getByTestId('dlg-recovery')).toBeVisible();
  await expect(p2.getByTestId('dlg-prompt')).toHaveCount(0);
  // 菜单命令在这期间也不起作用
  for (const cmd of ['newArticle', 'manage', 'changePassword', 'help', 'find', 'save']) await sendCommand(r2, cmd);
  await p2.waitForTimeout(200);
  await expect(p2.getByTestId('dlg-recovery')).toBeVisible();
  await expect(p2.locator('.modal')).toHaveCount(1);

  await p2.getByTestId('recovery-apply').click();
  await expect(p2.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('已保存。没保存的一句。');
});

// ---------------------------------------------------------------------------
// 只读
// ---------------------------------------------------------------------------

test('回收站里的文章：菜单里的撤销、格式命令（以及它们的快捷键）都改不了它', async () => {
  const { page } = r;
  await writeArticle(r, '留着的', '别的文章');
  await writeArticle(r, '要删的', '第一句。');
  await page.waitForTimeout(700);
  await page.keyboard.type('第二句。');
  await save(r);
  await sendCommand(r, 'trashArticle');
  await expect(page.getByTestId('nav-trash')).toContainText('1');
  await save(r); // “移到回收站”本身是一处改动：先存掉，下面才看得出有没有多出别的改动
  await page.getByTestId('nav-trash').click();
  await row(r, '要删的').click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await expect(doc(r)).toHaveAttribute('contenteditable', 'false');

  for (const cmd of ['undo', 'undo', 'redo', 'bold', 'italic', 'bulletList', 'orderedList', 'pasteFormat', 'clearFormat']) await sendCommand(r, cmd);
  await doc(r).click();
  for (const key of [`${MOD}+z`, `${MOD}+b`, `${MOD}+Shift+8`, 'Control+z', 'Control+y']) await page.keyboard.press(key);
  await page.waitForTimeout(600);
  await expect(doc(r)).toHaveText('第一句。第二句。');
  await expect(doc(r).locator('ul, ol, strong, em')).toHaveCount(0);
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/); // 没有多出任何改动

  // 还原之后一切正常：内容原样，可以编辑，撤销也回来了
  await page.getByTestId('restore-article').click();
  await expect(doc(r)).toHaveAttribute('contenteditable', 'true');
  await expect(doc(r)).toHaveText('第一句。第二句。');
  await sendCommand(r, 'undo');
  await expect(doc(r)).toHaveText('第一句。');
});

// ---------------------------------------------------------------------------
// 撤销不串门
// ---------------------------------------------------------------------------

test('标题框里的撤销只撤销标题：多按几次不会动到正文，换了文章也不会带出上一篇的标题', async () => {
  const { page } = r;
  const title = page.getByTestId('title-input');
  await writeArticle(r, '乙', '乙的正文');
  await page.getByTestId('new-article').click();
  await expect(title).toBeFocused();
  await title.press('Enter');
  await page.keyboard.type('甲的正文刚写的一句'); // 回车之后紧接着打的字就已经进正文了（焦点是当场移过去的）
  await expect(doc(r)).toHaveText('甲的正文刚写的一句');
  await expect(title).toHaveValue('');
  await title.click();
  await page.keyboard.type('ABC');
  await expect(row(r, 'ABC')).toHaveCount(1);

  // 多按几次撤销：标题回到空，正文纹丝不动，焦点还在标题框
  for (let i = 0; i < 4; i++) await page.keyboard.press(`${MOD}+z`);
  await expect(title).toHaveValue('');
  await expect(title).toBeFocused();
  await expect(doc(r)).toHaveText('甲的正文刚写的一句');
  // 重做
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(title).toHaveValue('ABC');
  // 菜单里的“撤销”也一样；Ctrl+Z / Ctrl+Y 在 macOS 上同样可用
  await sendCommand(r, 'undo');
  await expect(title).toHaveValue('');
  await page.keyboard.press('Control+y');
  await expect(title).toHaveValue('ABC');
  await page.keyboard.press('Control+z');
  await expect(title).toHaveValue('');
  await sendCommand(r, 'redo');
  await expect(title).toHaveValue('ABC');
  await page.waitForTimeout(500);
  await expect(doc(r)).toHaveText('甲的正文刚写的一句');

  // 换到另一篇：在它的标题框里撤销，什么都不会发生（这一篇的标题没改过）
  await row(r, /^乙/).click();
  await expect(doc(r)).toHaveText('乙的正文');
  await title.click();
  for (let i = 0; i < 3; i++) await page.keyboard.press(`${MOD}+z`);
  await sendCommand(r, 'undo');
  await expect(title).toHaveValue('乙');
  await expect(doc(r)).toHaveText('乙的正文');
  await row(r, 'ABC').click();
  await expect(title).toHaveValue('ABC');
  await expect(doc(r)).toHaveText('甲的正文刚写的一句');
});

test('搜索框、查找框里的撤销同样只管自己；正文自己的撤销不受影响', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '正文第一句。');
  const search = page.getByTestId('search-input');
  await search.click();
  await page.keyboard.type('zz');
  await expect(search).toHaveValue('zz');
  for (let i = 0; i < 4; i++) await page.keyboard.press(`${MOD}+z`);
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await sendCommand(r, 'undo');
  await page.waitForTimeout(400);

  await page.getByTestId('article-row').first().click();
  await expect(doc(r)).toHaveText('正文第一句。');
  await doc(r).click();
  await page.keyboard.press(`${MOD}+f`);
  const find = page.getByTestId('find-input');
  await expect(find).toBeFocused();
  await page.keyboard.type('第一');
  for (let i = 0; i < 4; i++) await page.keyboard.press(`${MOD}+z`);
  await expect(find).toHaveValue('');
  await expect(doc(r)).toHaveText('正文第一句。');
  await page.keyboard.press('Escape');

  // 回到正文：编辑器自己的撤销历史完好
  await doc(r).click();
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).not.toHaveText('正文第一句。');
});

// ---------------------------------------------------------------------------
// 标题、批注和正文是分开的
// ---------------------------------------------------------------------------

test('光标在标题里、在批注里：工具栏整排都灰，怎么点正文都不变，标题还选中着，批注还能接着写；点回正文又能用了', async () => {
  const { page } = r;
  const title = page.getByTestId('title-input');
  const note = page.getByTestId('note-input');
  const live = page.getByTestId('toolbar').locator('button:enabled');
  /** 每个按钮、按钮之间的空当都连点两下：头一下要是把焦点带走了，工具栏又亮起来，第二下改的就是正文。 */
  const clickEverything = async (): Promise<void> => {
    const boxes = await page.getByTestId('toolbar').locator('button, .tb-sep').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    for (const { x, y, width, height } of boxes) for (let i = 0; i < 2; i++) await page.mouse.click(x + width / 2, y + height / 2);
  };
  await writeArticle(r, '标题', '第一行普通文字');
  await dragOver(r, '普通');

  await title.click();
  await page.keyboard.press(`${MOD}+a`);
  await expect(live).toHaveCount(0);
  const before = await doc(r).innerHTML();
  await clickEverything();
  await page.keyboard.type('新标题'); // 换掉的是选中的标题，不是正文里选着的那两个字
  await expect(title).toHaveValue('新标题');
  expect(await doc(r).innerHTML()).toBe(before);

  await dragOver(r, '第一');
  await page.getByTestId('tb-annotate').click();
  await page.keyboard.type('写到');
  await expect(live).toHaveCount(0);
  await clickEverything();
  await page.keyboard.type('一半');
  await expect(note).toHaveValue('写到一半');
  await expect(doc(r).locator('p')).toHaveCSS('text-align', 'justify');

  await dragOver(r, '文字');
  await page.getByTestId('tb-bold').click();
  await expect(doc(r).locator('strong')).toHaveText('文字');

  // 拿着刷子点进标题：只有刷子还点得动，好把它放下
  await page.getByTestId('tb-painter').click();
  await title.click();
  await expect(live).toHaveCount(1);
  await page.getByTestId('tb-painter').click();
  await expect(live).toHaveCount(0);
  await expect(title).toBeFocused();
});

test('光标在标题里：菜单“插入”不往正文里放东西，说一声先点哪儿；工具栏的菜单开着时按 ⌘N，光标去了新的标题，菜单也收起', async () => {
  const { page } = r;
  const title = page.getByTestId('title-input');
  await writeArticle(r, '标题', '第一行');
  const path = r.file('a.png');
  await writePng(path, 40, 30, () => [200, 80, 80]);
  await r.queueImages([path]);
  await title.click();
  for (const command of ['insertImage', 'insertTable', 'insertChat', 'chatFromShot', 'insertLink']) await sendCommand(r, command);
  await expect(page.locator('.toast')).toHaveText('没有插入：光标不在正文里。先在正文里点一下要放的地方。');
  await page.waitForTimeout(300);
  await expect(page.locator('.modal')).toHaveCount(0);
  await expect(doc(r).locator('figure')).toHaveCount(0);
  await expect(title).toBeFocused();

  await doc(r).click();
  await sendCommand(r, 'insertTable');
  await expect(doc(r).locator('table')).toHaveCount(1);

  await page.getByTestId('tb-font').click();
  await expect(page.getByTestId('font-menu')).toBeVisible();
  await page.keyboard.press(`${MOD}+n`);
  await expect(title).toHaveValue('');
  await expect(title).toBeFocused();
  await expect(page.getByTestId('font-menu')).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// 全选
// ---------------------------------------------------------------------------

test('全选：在输入框、对话框里，选的是那里的；别的时候选的都是正文，点过旁边的空白、焦点在列表上也一样', async () => {
  const { page } = r;
  const title = page.getByTestId('title-input');
  const count = page.getByTestId('word-count');
  const picked = (): Promise<string> => page.evaluate(() => getSelection()!.toString());
  await writeArticle(r, '看海', '旧的一版');
  await save(r);
  await page.keyboard.type('后来写的');
  await save(r);

  for (const pick of [() => page.keyboard.press(`${MOD}+a`), () => sendCommand(r, 'selectAll')]) {
    await title.click();
    await pick();
    await expect.poll(picked).toBe('看海');
    await expect(title).toBeFocused();
    await expect(count).toHaveText('8 字'); // 正文没有选中

    // 日期框：选中整个日期，再按退格就清空
    await page.getByTestId('meta-inherent').click();
    const date = page.getByTestId('inherent-input');
    await date.click({ position: { x: 20, y: 10 } });
    await pick();
    await page.keyboard.press('Backspace');
    await expect(date).toHaveValue('');
    await page.keyboard.press('Escape');

    // 历史版本：选中的是正在看的那一版，可以复制
    await sendCommand(r, 'showHistory');
    await page.locator('.history-item').last().click();
    await expect(page.locator('.history-doc')).toHaveText('旧的一版');
    await pick();
    await expect.poll(picked).toMatch(/^看海\s+旧的一版$/);
    await page.keyboard.press('Escape');

    for (const elsewhere of [() => page.locator('.page').click({ position: { x: 10, y: 250 } }), () => row(r, '看海').click()]) {
      await elsewhere();
      await expect(doc(r)).not.toBeFocused();
      await pick();
      await expect(count).toHaveText('已选 8 / 8 字');
      await expect(doc(r)).toBeFocused(); // 接着打字、删除，动的就是选中的这些
      await page.keyboard.press('ArrowRight');
    }
  }
});

test('菜单上的“全选”：这个窗口在最前面，由界面去选；系统的对话框在前面，交给系统，不动后面的正文；右键菜单上的也由界面去选', async () => {
  const { page } = r;
  const count = page.getByTestId('word-count');
  await writeArticle(r, '看海', '一句话');
  /** 点一下，返回交给系统去做的事。测试里不弹出系统的对话框，窗口也不一定真的在最前面，所以由 front 说了算。 */
  const choose = (front: boolean): Promise<string[]> =>
    r.app.evaluate(({ BrowserWindow, Menu }, front) => {
      const system: string[] = [];
      BrowserWindow.getFocusedWindow = () => (front ? BrowserWindow.getAllWindows()[0]! : null);
      Menu.sendActionToFirstResponder = (action) => void system.push(action);
      const named = (items: Electron.MenuItem[], label: string): Electron.MenuItem => items.find((i) => i.label === label)!;
      named(named(Menu.getApplicationMenu()!.items, '编辑').submenu!.items, '全选').click();
      return system;
    }, front);
  expect(await choose(false)).toEqual(process.platform === 'darwin' ? ['selectAll:'] : []);
  await page.waitForTimeout(200);
  await expect(count).toHaveText('3 字');
  expect(await choose(true)).toEqual([]);
  await expect(count).toHaveText('已选 3 / 3 字');

  await doc(r).click({ button: 'right' });
  expect((await r.menus()).at(-1)!.find((i) => i.label === '全选')).toEqual({ label: '全选', enabled: true, command: 'selectAll' });
});

// ---------------------------------------------------------------------------
// 按键
// ---------------------------------------------------------------------------

test('方向键不在标题和正文之间来回：上下左右按到头就停住，按着 ⇧、⌥、⌘ 也一样，接着打的字还在自己那边', async () => {
  const { page } = r;
  const title = page.getByTestId('title-input');
  /** 每个方向都按到头还接着按，每按一下焦点都还在 field 里。 */
  const stays = async (field: Locator): Promise<void> => {
    await field.click();
    for (const held of ['', 'Shift+', 'Alt+', `${MOD}+`]) {
      for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight']) {
        for (let i = 0; i < 4; i++) {
          await page.keyboard.press(held + key);
          await expect(field, held + key).toBeFocused();
        }
      }
    }
  };

  await writeArticle(r, '标题', '第一行');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二行');
  for (const field of [title, doc(r)]) {
    await stays(field);
    for (const [key, word] of [['ArrowUp', '上'], ['ArrowDown', '下']] as const) {
      for (let i = 0; i < 2; i++) await page.keyboard.press(key);
      await page.keyboard.type(word);
    }
  }
  await expect(title).toHaveValue('上标题下');
  await expect(doc(r).locator('p')).toHaveText(['上第一行', '第二行下']);

  // 正文以物体开头：往上先选中它，再到它前面，就到头了
  await writeArticle(r, '表格开头', '');
  await sendCommand(r, 'insertTable');
  await stays(doc(r));
  await expect(title).toHaveValue('表格开头');
});

test('输入法选词期间的回车、Esc、方向键不会被当成界面的快捷操作', async () => {
  const { page } = r;
  await writeArticle(r, '甲', 'pinyin 拼音 内容');
  await writeArticle(r, '乙', '别的');
  const title = page.getByTestId('title-input');
  const search = page.getByTestId('search-input');

  // 标题框：选词时按回车，焦点不会跳到正文
  await title.click();
  await imeKey(r, 'title-input', 'Enter');
  await expect(title).toBeFocused();

  // 搜索框：回车确认候选词不会打开第一篇结果；Esc 取消选词不会清空搜索；↓ 不会跳进列表
  await search.click();
  await search.fill('pinyin');
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await imeKey(r, 'search-input', 'Enter');
  await imeKey(r, 'search-input', 'ArrowDown');
  await imeKey(r, 'search-input', 'Escape');
  await page.waitForTimeout(200);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('pinyin');
  await expect(page.getByTestId('findbar')).toHaveCount(0);
  await expect(title).toHaveValue('乙'); // 没有切到搜出来的那一篇
  // 不在选词时，这些键照常工作
  await search.press('Enter');
  await expect(title).toHaveValue('甲');
  await expect(page.getByTestId('findbar')).toBeVisible();

  // 查找框：Esc 取消选词不会把查找条关掉
  const find = page.getByTestId('find-input');
  await find.click();
  await imeKey(r, 'find-input', 'Escape');
  await page.waitForTimeout(100);
  await expect(page.getByTestId('findbar')).toBeVisible();
  await find.press('Escape');
  await expect(page.getByTestId('findbar')).toHaveCount(0);

  // 重命名类别：Esc 取消选词不会放弃重命名；真正按 Esc 放弃时，改了一半的名字不会被存下来
  await sendCommand(r, 'manage');
  await page.locator('.manage-row button[title="重命名"]').first().click();
  const rename = page.locator('.manage-edit input');
  await rename.fill('改了一半的名字');
  await rename.evaluate((el) => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
  });
  await expect(rename).toHaveValue('改了一半的名字');
  await rename.press('Escape');
  await expect(page.locator('.manage-edit')).toHaveCount(0);
  await expect(page.getByTestId('dlg-manage')).toBeVisible();
  await expect(page.locator('.manage-name').first()).toHaveText('日记');
  await page.waitForTimeout(300);
  await expect(page.locator('.manage-name').first()).toHaveText('日记');
});

test('macOS：Ctrl+N、Ctrl+F 是文本框里的移动光标键，不会被当成“新建文章”“查找”', async () => {
  test.skip(process.platform !== 'darwin', '只和 macOS 有关');
  const { page } = r;
  await writeArticle(r, '甲', '第一行');
  await page.keyboard.press('Control+n');
  await page.keyboard.press('Control+f');
  await page.waitForTimeout(400);
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await expect(page.getByTestId('findbar')).toHaveCount(0);
  await expect(page.getByTestId('title-input')).toHaveValue('甲');
  // ⌘F、⌘N 照常
  await page.keyboard.press('Meta+f');
  await expect(page.getByTestId('find-input')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Meta+n');
  await expect(page.getByTestId('article-row')).toHaveCount(2);
});

test('新建文章没有建成（主进程报错）：屏幕上还是原来那篇，光标回到正文里，可以接着写', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的内容。');
  await r.app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __failCreate: boolean };
    g.__failCreate = true;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      if (g.__failCreate && method === 'createArticle') {
        await new Promise((res) => setTimeout(res, 200));
        return { ok: false, error: { code: 'IO', message: '这次没有建成' } };
      }
      return real(event, method, args);
    });
  });

  await doc(r).click();
  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.press(`${MOD}+n`);
  await expect(page.locator('.toast').filter({ hasText: '新建文章失败' })).toHaveCount(1);
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await expect(page.getByTestId('title-input')).toHaveValue('甲');
  // 按下“新建”时焦点被拿走了（免得字落进原来那篇）；没建成，它得回到正文里，不然接下来打的字哪儿也不去
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('接着写。');
  await expect(doc(r)).toHaveText('甲的内容。接着写。');

  // 故障解除之后，新建照常
  await r.app.evaluate(() => {
    (globalThis as unknown as { __failCreate: boolean }).__failCreate = false;
  });
  await page.keyboard.press(`${MOD}+n`);
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await expect(page.getByTestId('title-input')).toBeFocused();
});

test('按下“新建文章”之后、新文章显示出来之前敲的字，不会落进原来那一篇', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的正文');
  await page.waitForTimeout(500);
  // 让主进程慢一点（真实情况：它正忙着保存一个很大的文件），把这段空当拉长到看得见
  await r.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      if (method === 'createArticle') await new Promise((res) => setTimeout(res, 400));
      return real(event, method, args);
    });
  });
  const title = page.getByTestId('title-input');

  // 光标在正文里时按 ⌘N，紧接着就打字
  await doc(r).click();
  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.press(`${MOD}+n`);
  await page.keyboard.type('这几个字敲早了 too early'); // 输入法上屏的字和直接敲的键都试
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('');
  await page.keyboard.type('乙');
  await expect(title).toHaveValue('乙');

  // 光标在标题框里时也一样
  await page.keyboard.press(`${MOD}+n`);
  await page.keyboard.type('又敲早了');
  await expect(page.getByTestId('article-row')).toHaveCount(3);
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('');
  await page.keyboard.type('丙');
  await page.waitForTimeout(500);

  await row(r, /^甲/).click();
  await expect(doc(r)).toHaveText('甲的正文');
  await expect(title).toHaveValue('甲');
  await row(r, /^乙/).click();
  await expect(title).toHaveValue('乙');
  await expect(doc(r)).toHaveText('');
});

// ---------------------------------------------------------------------------
// 查找条
// ---------------------------------------------------------------------------

test('查找条：再按一次查找不会清空查找词；关掉之后回到查过的文章没有残留高亮；替换逐处前进', async () => {
  const { page } = r;
  await writeArticle(r, '乙', 'nothing here');
  await writeArticle(r, '甲', 'foo bar foo');
  await page.keyboard.press(`${MOD}+f`);
  const find = page.getByTestId('find-input');
  await find.fill('foo');
  await expect(doc(r).locator('.jp-find')).toHaveCount(2);

  await doc(r).click(); // 光标回到正文
  await page.keyboard.press(`${MOD}+f`); // 再回查找框
  await expect(find).toBeFocused();
  await expect(find).toHaveValue('foo');
  await expect(doc(r).locator('.jp-find')).toHaveCount(2);

  await row(r, /^乙/).click(); // 查找条开着换一篇：查找词套用到新文章上
  await expect(doc(r)).toHaveText('nothing here');
  await expect(page.getByTestId('find-count')).toHaveText('无结果');
  await page.getByTestId('find-close').click();
  await expect(page.getByTestId('findbar')).toHaveCount(0);
  await row(r, /^甲/).click();
  await expect(doc(r)).toHaveText('foo bar foo');
  await page.waitForTimeout(200);
  await expect(doc(r).locator('.jp-find')).toHaveCount(0);

  // 换上去的文字里又含有查找词：每按一次仍然前进一处
  await writeArticle(r, '丙', 'cat cat cat');
  await page.keyboard.press(`${MOD}+f`);
  await page.getByTestId('find-input').fill('cat');
  await page.getByTestId('find-toggle-replace').click();
  await page.getByTestId('replace-input').fill('cats');
  for (let i = 0; i < 3; i++) await page.getByTestId('replace-one').click();
  await expect(doc(r)).toHaveText('cats cats cats');
});

// ---------------------------------------------------------------------------
// 空白草稿
// ---------------------------------------------------------------------------

test('只新建了一篇文章、什么都没写：不算有改动——关窗口不询问，崩溃后也没有东西要恢复', async () => {
  const { page } = r;
  await writeArticle(r, '已有的', '内容');
  await save(r);
  const before = await readFile(r.file());

  await page.getByTestId('new-article').click();
  await expect(page.getByTestId('title-input')).toBeFocused();
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await page.waitForTimeout(600);
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  expect(await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle())).not.toContain('●');
  await page.keyboard.press(`${MOD}+s`);
  await page.waitForTimeout(300);
  expect((await readFile(r.file())).equals(before)).toBe(true);

  await page.waitForTimeout(2500); // 给恢复日志足够的时间（它不应该出现）
  await r.kill();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('workspace')).toBeVisible();
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(r2.page.getByTestId('article-row')).toHaveCount(1);

  // 再新建一篇空白的，直接关窗口：不询问
  await r2.page.getByTestId('new-article').click();
  await expect(r2.page.getByTestId('article-row')).toHaveCount(2);
  const asked = (await r2.shownMessages()).length;
  await clickWindowClose(r2);
  await expect.poll(() => windowCount(r2!).catch(() => 0)).toBe(0);
  expect((await r2.shownMessages().catch(() => [])).length).toBeLessThanOrEqual(asked);
  expect((await readFile(r.file())).equals(before)).toBe(true);
});

// ---------------------------------------------------------------------------
// 界面自己重新加载
// ---------------------------------------------------------------------------

test('界面自己发起的重新加载（出错页上那个按钮走的路）能回到现场，之后菜单和关闭流程照常', async () => {
  const { page } = r;
  await writeArticle(r, '重新加载', '第一段。');
  await save(r);
  await page.keyboard.type('未保存的第二句。');
  await page.waitForTimeout(600);

  await page.evaluate(() => {
    (window as unknown as { __before: boolean }).__before = true;
    setTimeout(() => window.location.reload(), 0);
  });
  await expect.poll(() => page.evaluate(() => (window as unknown as { __before?: boolean }).__before === undefined).catch(() => false)).toBe(true);
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(doc(r)).toHaveText('第一段。未保存的第二句。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  // 主进程知道界面已经重新准备好了：菜单命令能到，关闭前也会先来要没同步的内容
  await doc(r).click();
  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.type('重新加载之后写的。');
  await r.queueAnswer(0); // 关闭时选“保存”
  await clickWindowClose(r); // 这句话还在 350 毫秒的同步间隔里
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(doc(r2)).toHaveText('第一段。未保存的第二句。重新加载之后写的。');

  // 跳到别处仍然是不允许的。（被拦下的跳转会让 Playwright 一直以为“页面正在跳转”，
  // 所以这之后改从主进程这边读页面的状态。）
  const inPage = <T>(js: string): Promise<T> =>
    r2!.app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code) as Promise<T>, js);
  await r2.page.evaluate(() => {
    setTimeout(() => (window.location.href = 'https://example.com/'), 0);
  });
  await r2.page.waitForTimeout(500);
  expect(await inPage<string>('location.protocol')).toBe('file:');
  expect(await inPage<boolean>(`!!document.querySelector('[data-testid="workspace"]')`)).toBe(true);
  expect(await inPage<string>(`document.querySelector('.page-body .jp-doc').textContent`)).toBe('第一段。未保存的第二句。重新加载之后写的。');
  await sendCommand(r2, 'newArticle'); // 界面还在，主进程也知道它还在：菜单命令照常送达
  await expect.poll(() => inPage<number>(`document.querySelectorAll('[data-testid="article-row"]').length`)).toBe(2);
});

// ---------------------------------------------------------------------------
// 同步失败
// ---------------------------------------------------------------------------

test('有修改交不到后台时：状态栏一直标着，保存会先问，关窗口会先警告', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '保存得了的内容。');
  await save(r);

  // 让主进程拒收这篇文章之后的正文修改（真实情况：单篇文章超过了大小上限）
  await r.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      const input = Array.isArray(args) ? (args[1] as { doc?: unknown } | undefined) : undefined;
      if (method === 'updateArticle' && input?.doc) {
        return { ok: false, error: { code: 'INVALID', message: '单篇文章内容过大' } };
      }
      return real(event, method, args);
    });
  });

  await page.keyboard.type('这一段同步不过去。');
  await expect(page.locator('.toast')).toContainText('没能存进后台');
  const state = page.getByTestId('save-state');
  await expect(state).toHaveClass(/stuck/);
  await expect(state).toContainText('没能存进后台');
  await r.shot('20-sync-failed');

  // 保存：先说清楚；取消就不存
  await page.keyboard.press(`${MOD}+s`);
  await expect.poll(async () => (await r.shownMessages()).some((m) => m.message.includes('这次保存不会包含它们'))).toBe(true);
  expect((await r.shownMessages()).at(-1)!.buttons).toEqual(['先保存其余内容', '取消']);
  await expect(state).toHaveClass(/stuck/);

  // 关窗口：先警告，默认是“返回”
  await clickWindowClose(r);
  await expect.poll(async () => (await r.shownMessages()).some((m) => m.message.includes('关闭会丢掉它们'))).toBe(true);
  expect((await r.shownMessages()).at(-1)!.buttons).toEqual(['返回', '仍然关闭']);
  expect(await windowCount(r)).toBe(1);
  await expect(doc(r)).toHaveText('保存得了的内容。这一段同步不过去。'); // 内容还在窗口里，可以复制出来

  // 明确选择“仍然关闭”才会关
  await r.queueAnswer(1);
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(doc(r2)).toHaveText('保存得了的内容。');
});

test('同步失败的文章不在屏幕上时：状态栏和列表照样标着，点状态栏能回到那一篇；能交了之后补交、存进文件', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '保存得了的内容。');
  await save(r);

  // 让主进程拒收带有这句话的正文（真实情况：单篇文章超过了大小上限）
  await r.app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __rejecting: boolean };
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    g.__rejecting = true;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      const input = Array.isArray(args) ? (args[1] as { doc?: unknown } | undefined) : undefined;
      if (g.__rejecting && method === 'updateArticle' && input?.doc && JSON.stringify(input.doc).includes('同步不过去')) {
        return { ok: false, error: { code: 'INVALID', message: '单篇文章内容过大' } };
      }
      return real(event, method, args);
    });
  });
  await page.keyboard.type('这一段同步不过去。');
  const state = page.getByTestId('save-state');
  await expect(state).toHaveClass(/stuck/);

  // 去写另一篇：屏幕上这篇没问题，但状态栏和列表仍然标着那一篇
  await writeArticle(r, '乙', '别的文章。');
  await expect(row(r, '乙')).toHaveClass(/active/);
  await expect(state).toHaveClass(/stuck/);
  await expect(state).toContainText('有 1 篇文章的修改没能存进后台');
  await expect(row(r, '甲').getByTestId('row-unsynced')).toHaveCount(1);
  await expect(row(r, '乙').getByTestId('row-unsynced')).toHaveCount(0);
  await page.waitForTimeout(5000); // 提示条过几秒就消失了；状态栏和列表上的标记不能跟着消失
  await expect(state).toContainText('有 1 篇文章的修改没能存进后台');
  await expect(row(r, '甲').getByTestId('row-unsynced')).toHaveCount(1);
  await r.shot('21-sync-failed-elsewhere');

  // 先保存其余的：存完之后也不能说“已保存”
  await r.queueAnswer(0);
  await page.keyboard.press(`${MOD}+s`);
  await expect.poll(async () => (await r.shownMessages()).some((m) => m.message.includes('这次保存不会包含它们'))).toBe(true);
  await expect(row(r, '乙').locator('.dirty-dot')).toHaveCount(0); // 乙存好了
  await expect(state).toHaveClass(/stuck/);
  await expect(state).not.toContainText('已保存');
  await expect(state).toBeEnabled();

  // 点状态栏：回到那一篇，内容还在
  await state.click();
  await expect(row(r, '甲')).toHaveClass(/active/);
  await expect(page.getByTestId('title-input')).toHaveValue('甲');
  await expect(doc(r)).toHaveText('保存得了的内容。这一段同步不过去。');
  await expect(state).toContainText('点这里重试');

  // 能交了之后（这里直接让主进程不再拒收）：点一下重试，交出去并保存
  await r.app.evaluate(() => {
    (globalThis as unknown as { __rejecting: boolean }).__rejecting = false;
  });
  await state.click();
  await expect(state).not.toHaveClass(/stuck/);
  await expect(state).not.toHaveClass(/dirty/);
  await expect(page.getByTestId('row-unsynced')).toHaveCount(0);

  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await row(r2, '甲').click();
  await expect(doc(r2)).toHaveText('保存得了的内容。这一段同步不过去。');
  await row(r2, '乙').click();
  await expect(doc(r2)).toHaveText('别的文章。');
});

test('保存还在写盘时关窗口：等它写完——写成了就直接关，不会趁“正在保存”问一句“要保存吗”', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '第一版。');
  await save(r);

  await slowWrites(r, 1500);
  await page.keyboard.type('第二版。');
  await page.keyboard.press(`${MOD}+s`);
  await expect(page.getByTestId('save-state')).toContainText('正在保存');
  await page.waitForTimeout(300); // 这时保存已经在写盘
  await clickWindowClose(r);
  await page.waitForTimeout(400);
  expect(await windowCount(r)).toBe(1); // 还在等那次保存
  expect((await r.shownMessages()).length).toBe(0); // 没有趁这时候问“要保存吗”

  await expect.poll(() => windowCount(r).catch(() => 0), { timeout: 10_000 }).toBe(0);
  expect((await r.shownMessages()).length).toBe(0); // 存上了，没什么可问的
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('第一版。第二版。');
});

test('保存还在写盘时关窗口，等它写完的这会儿接着打的字：照样问要不要保存，一个字都不丢', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '第一版。');
  await save(r);

  await slowWrites(r, 1000);
  await page.keyboard.type('第二版。');
  await page.keyboard.press(`${MOD}+s`);
  await expect(page.getByTestId('save-state')).toContainText('正在保存');
  await r.queueAnswer(0);
  await clickWindowClose(r);
  // 一直打到那次保存快写完：打字不停，界面就先攒着，这些字主进程还不知道
  const more = 'abcdefghij';
  await page.keyboard.type(more, { delay: 80 });
  await expect.poll(() => windowCount(r).catch(() => 0), { timeout: 10_000 }).toBe(0);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(doc(r2)).toHaveText(`第一版。第二版。${more}`);
});

test('保存还在写盘时关窗口，而那次保存最后没写成：窗口不关，只报“保存没有成功”；内容都还在，之后能存上', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '第一版。');
  await save(r);

  await slowWrites(r, 1200, true); // 写到最后一步，磁盘满了
  await page.keyboard.type('第二版。');
  await page.keyboard.press(`${MOD}+s`);
  await expect(page.getByTestId('save-state')).toContainText('正在保存');
  await page.waitForTimeout(300);
  await clickWindowClose(r); // 以为存上了，顺手关窗口
  await expect
    .poll(async () => (await r.shownMessages()).map((m) => m.message), { timeout: 10_000 })
    .toEqual(['保存没有成功']);
  await page.waitForTimeout(500);
  expect(await windowCount(r)).toBe(1); // 这次关闭作罢
  expect((await r.shownMessages()).map((m) => m.message)).toEqual(['保存没有成功']); // 也没有再叠一个“要保存吗”
  await expect(doc(r)).toHaveText('第一版。第二版。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  // 磁盘好了：再存就存上了，这回关窗口照常
  await slowWrites(r, 0);
  await save(r);
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('第一版。第二版。');
});

test('关窗口时界面迟迟交不出最后的修改（正忙着同步）：先问一句，不会当作“都交过来了”悄悄关掉', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '已经保存的内容。');
  await save(r);

  // 让主进程处理正文同步时慢得离谱（真实情况：文章非常大，或者机器正忙）
  await r.app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __slowSync: boolean };
    g.__slowSync = true;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      const input = Array.isArray(args) ? (args[1] as { doc?: unknown } | undefined) : undefined;
      if (g.__slowSync && method === 'updateArticle' && input?.doc) await new Promise((res) => setTimeout(res, 6000));
      return real(event, method, args);
    });
  });
  await page.keyboard.type('最后这一句还在路上。');
  // 主进程要好几秒才收得完这一句，状态栏却当场就不再说“已保存”，按钮也点得了
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/, { timeout: 2000 });
  await expect(page.getByTestId('save-state')).toBeEnabled();
  await clickWindowClose(r); // 话音未落就关窗口
  await expect
    .poll(async () => (await r.shownMessages()).some((m) => m.message.includes('界面没有及时回应')), { timeout: 10_000 })
    .toBe(true);
  expect((await r.shownMessages()).at(-1)!.buttons).toEqual(['返回', '仍然关闭']);
  expect(await windowCount(r)).toBe(1); // 默认是“返回”：窗口还在，内容也还在
  await expect(doc(r)).toHaveText('已经保存的内容。最后这一句还在路上。');

  // 等它交完再关：这回照常询问是否保存，选“保存”
  await r.app.evaluate(() => {
    (globalThis as unknown as { __slowSync: boolean }).__slowSync = false;
  });
  await expect.poll(() => r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle()), { timeout: 15_000 }).toContain('●');
  await r.queueAnswer(0);
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('已经保存的内容。最后这一句还在路上。');
});

/** 主进程关文件时的收尾（清恢复数据）停在半路，等放行（真实情况：磁盘慢，或者有很多没保存的图片要清）。reached：到那一步了没有。 */
async function holdClosing(run: Running): Promise<{ reached: () => Promise<boolean>; release: () => Promise<void> }> {
  type Hold = { __closeHold?: { reached: boolean; gate: Promise<void>; release: () => void } | null; __closeHoldOn?: boolean };
  await run.app.evaluate(() => {
    const g = globalThis as unknown as Hold;
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    g.__closeHold = { reached: false, gate, release };
    if (g.__closeHoldOn) return;
    g.__closeHoldOn = true;
    const fsp = process.mainModule!.require('node:fs/promises') as typeof import('node:fs/promises');
    const realUnlink = fsp.unlink;
    fsp.unlink = (async (path: Parameters<typeof realUnlink>[0]) => {
      const hold = g.__closeHold;
      if (hold && String(path).endsWith('.jpj')) {
        g.__closeHold = null;
        hold.reached = true;
        await hold.gate;
      }
      return realUnlink(path);
    }) as typeof realUnlink;
  });
  const hold = await run.app.evaluateHandle(() => (globalThis as unknown as Hold).__closeHold!);
  return { reached: () => hold.evaluate((h) => h.reached), release: () => hold.evaluate((h) => h.release()) };
}

test('没有要问的、这就关：从主进程收完修改到真的关掉，页面是锁住的，打不进字——关文件、退出（关窗口）都一样', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '起点');
  await save(r);

  // 关闭文件
  let closing = await holdClosing(r);
  await sendCommand(r, 'closeFile');
  await expect.poll(closing.reached).toBe(true);
  // 以前：这时还打得进字，屏幕上看着有了，文件随即关掉，那几个字哪儿都找不回来
  await page.keyboard.type('本段已经显示');
  await sendCommand(r, 'newArticle');
  await expect(doc(r)).toHaveText('起点');
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  expect(await page.evaluate(() => document.querySelector('.app-main')!.hasAttribute('inert'))).toBe(true);
  await expect(page.getByTestId('busy')).toContainText('正在关闭');
  await closing.release();
  await expect(page.locator('.welcome')).toBeVisible();
  await expect(page.getByTestId('busy')).toHaveCount(0);
  expect((await r.shownMessages()).length).toBe(0); // 本来就没有要问的

  // 再打开，这回退出（窗口一个个关，走的是关窗口那条路）
  await page.locator('.recent-item').click();
  await page.getByTestId('pw-input').fill('correct-horse-battery');
  await page.getByTestId('pw-submit').click();
  await expect(doc(r)).toHaveText('起点');
  await doc(r).click();
  closing = await holdClosing(r);
  await r.app.evaluate(({ app }) => app.quit());
  await expect.poll(closing.reached).toBe(true);
  await page.keyboard.type('本段已经显示');
  await expect(doc(r)).toHaveText('起点');
  await closing.release();
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('起点');
});

/** 界面交完修改的回话，主进程晚一点才收到：从现在起的第二次扣住，等放行。held：扣住了没有。 */
async function holdSecondFlushDone(run: Running): Promise<{ held: () => Promise<boolean>; release: () => Promise<void> }> {
  type Hold = { __doneSeen: number; __doneHeld: boolean; __releaseDone: () => void };
  await run.app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as Hold;
    g.__doneSeen = 0;
    g.__doneHeld = false;
    const gate = new Promise<void>((res) => (g.__releaseDone = res));
    const [real] = ipcMain.listeners('jp:flush-done') as ((...a: unknown[]) => void)[];
    ipcMain.removeAllListeners('jp:flush-done');
    ipcMain.on('jp:flush-done', async (...args: unknown[]) => {
      if (++g.__doneSeen === 2) {
        g.__doneHeld = true;
        await gate;
      }
      real!(...args);
    });
  });
  return {
    held: () => run.app.evaluate(() => (globalThis as unknown as Hold).__doneHeld),
    release: () => run.app.evaluate(() => (globalThis as unknown as Hold).__releaseDone()),
  };
}

test('主进程刚收完修改、还没来得及关的那一瞬间打的字：交得出来，照常问要不要保存；选“取消”，光标还在原处，接着写', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '起点');
  await save(r);

  const done = await holdSecondFlushDone(r);
  await r.queueAnswer(2); // “要保存吗”：取消
  await clickWindowClose(r);
  await expect.poll(done.held).toBe(true);
  // 界面已经把手上的都交了（这时手上什么都没有）；主进程还以为没有修改，正要关
  await page.keyboard.type('，最后一句');
  await done.release();
  // 以前：窗口就这么关了，没有询问，最后一句没了
  await expect.poll(async () => (await r.shownMessages()).map((m) => m.message)).toEqual(['“日记”有未保存的更改，要保存吗？']);
  expect(await windowCount(r)).toBe(1);
  await expect(page.getByTestId('busy')).toHaveCount(0);
  await expect(doc(r)).toHaveText('起点，最后一句');
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('，接着写');
  await expect(doc(r)).toHaveText('起点，最后一句，接着写');

  await r.queueAnswer(0); // 这回保存
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('起点，最后一句，接着写');
});

test('那一瞬间正在标题里用输入法组字：拼音也交得出来，照常询问；选“取消”，光标还在标题里', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '起点');
  await save(r);
  await page.getByTestId('title-input').click();
  const cdp = await page.context().newCDPSession(page);

  const done = await holdSecondFlushDone(r);
  await r.queueAnswer(2);
  await clickWindowClose(r);
  await expect.poll(done.held).toBe(true);
  await cdp.send('Input.imeSetComposition', { text: 'ni hao', selectionStart: 6, selectionEnd: 6 }); // 还在组字，没有上屏
  await done.release();
  await expect.poll(async () => (await r.shownMessages()).map((m) => m.message)).toEqual(['“日记”有未保存的更改，要保存吗？']);
  await expect(page.getByTestId('title-input')).toHaveValue('甲ni hao');
  await expect(page.getByTestId('title-input')).toBeFocused();
  await expect(row(r, '甲ni hao')).toHaveCount(1); // 主进程也是这个标题
  await expect(doc(r)).toHaveText('起点');
});

// ---------------------------------------------------------------------------
// 放弃未保存的修改
// ---------------------------------------------------------------------------

test('“放弃未保存的修改”做完之前页面是锁住的：点不动列表、打不进字、建不了文章；做完就是上次保存的样子', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的原文。');
  await writeArticle(r, '乙', '乙的原文。');
  await save(r);
  await page.keyboard.type('不想要的修改。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  // 让主进程的“放弃修改”等一等再做（真实情况：它排在一次还没写完的保存后面）
  await r.app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __revertGate: Promise<void>; __releaseRevert: () => void };
    g.__revertGate = new Promise<void>((res) => (g.__releaseRevert = res));
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      if (method === 'revert') await g.__revertGate;
      return real(event, method, args);
    });
  });
  const box = (await row(r, '甲').boundingBox())!;
  await r.queueAnswer(0);
  await sendCommand(r, 'revert');
  await expect(page.getByTestId('busy')).toBeVisible();
  await expect(page.getByTestId('busy')).toContainText('正在放弃未保存的修改');
  expect(await page.evaluate(() => document.querySelector('.app-main')!.hasAttribute('inert'))).toBe(true);

  // 这段时间里：点列表里的文章、打字、新建文章（快捷键也好、菜单也好）都不起作用
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.type('锁住期间敲的字');
  await page.keyboard.press(`${MOD}+n`);
  await sendCommand(r, 'newArticle');
  await sendCommand(r, 'trashArticle');
  await page.waitForTimeout(400);
  await r.shot('22-revert-busy');
  await expect(page.getByTestId('busy')).toBeVisible();
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await expect(page.locator('.article-row.active')).toHaveCount(0); // 屏幕上此刻没有文章

  await r.app.evaluate(() => (globalThis as unknown as { __releaseRevert: () => void }).__releaseRevert());
  await expect(page.getByTestId('busy')).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelector('.app-main')!.hasAttribute('inert'))).toBe(false);
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await expect(row(r, '乙')).toHaveClass(/active/); // 回到原来那一篇
  await expect(doc(r)).toHaveText('乙的原文。');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);

  // 之后一切照常：光标回到正文里，可以接着写
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('接着写。');
  await expect(doc(r)).toContainText('接着写。');
  await expect(doc(r)).toContainText('乙的原文。');
  await row(r, '甲').click();
  await expect(doc(r)).toHaveText('甲的原文。');
  await save(r);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await row(r2, '乙').click();
  await expect(doc(r2)).toContainText('接着写。');
  await expect(doc(r2)).not.toContainText('锁住期间敲的字');
  await expect(doc(r2)).not.toContainText('不想要的修改');
  await row(r2, '甲').click();
  await expect(doc(r2)).toHaveText('甲的原文。');
});

test('保存还没结束（而且又按了一次保存）时确认了“放弃修改”：先等保存都有了结果，按过保存的内容一个字都不丢', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '第一版。');
  await save(r);

  // 让主进程的保存慢下来（真实情况：文件很大，或者磁盘很慢）
  await r.app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      if (method === 'save') await new Promise((res) => setTimeout(res, 1500));
      return real(event, method, args);
    });
  });
  await page.keyboard.type('第二版。');
  await page.keyboard.press(`${MOD}+s`);
  await expect(page.getByTestId('save-state')).toContainText('正在保存');
  await page.keyboard.type('又写了一段，然后又按了一次保存。');
  await page.keyboard.press(`${MOD}+s`); // 上一次还没存完：排着，存完紧接着再存一次
  await r.queueAnswer(0); // “放弃修改”
  await sendCommand(r, 'revert');
  await expect(page.getByTestId('busy')).toBeVisible();
  await expect(page.getByTestId('save-state')).toContainText('正在保存');

  // 两次保存都结束之后才解锁；这时已经没有什么可放弃的了，屏幕上的内容原样还在
  await expect(page.getByTestId('busy')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('.toast').filter({ hasText: '没有可以放弃的' })).toHaveCount(1);
  await expect(doc(r)).toHaveText('第一版。第二版。又写了一段，然后又按了一次保存。');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await expect(doc(r)).toBeFocused(); // 光标回到正文里

  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('第一版。第二版。又写了一段，然后又按了一次保存。');
});

test('系统询问框还开着的时候，菜单里的命令（和它们的快捷键）、关窗口、退出都不会在它背后进行', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的内容。');
  await save(r);
  await page.keyboard.type('未保存的修改。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  await r.holdMessages(true);
  await clickMenu(r, '文件', '放弃未保存的修改…'); // 弹出询问框，用户还没回答
  await expect.poll(async () => (await r.shownMessages()).some((m) => m.message.includes('放弃所有未保存的修改'))).toBe(true);

  // 询问框挡得住鼠标键盘，挡不住菜单栏。这时点这些命令，都不该在它背后执行：
  await clickMenu(r, '文章', '新建文章');
  await clickMenu(r, '文章', '移到回收站');
  await clickMenu(r, '编辑', '撤销');
  await clickMenu(r, '文件', '保存');
  await clickMenu(r, '文件', '关闭文件');
  await clickMenu(r, '文章', '历史版本与修改记录…');
  // 关窗口、退出也一样：不在这个还没回答的询问框背后再叠一个“要保存吗”
  await clickWindowClose(r);
  await r.app.evaluate(({ app }) => app.quit());
  await page.waitForTimeout(400);
  expect(await windowCount(r)).toBe(1);
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await expect(doc(r)).toHaveText('甲的内容。未保存的修改。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await expect(page.getByTestId('dlg-history')).toHaveCount(0);
  await expect(page.getByTestId('workspace')).toBeVisible();
  expect((await r.shownMessages()).length).toBe(1); // 也没有叠出别的询问框

  // 回答“取消”：什么都没放弃
  await r.queueAnswer(1);
  await r.holdMessages(false);
  await page.waitForTimeout(300);
  await expect(doc(r)).toHaveText('甲的内容。未保存的修改。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  // 询问框关了之后，菜单照常
  await clickMenu(r, '文件', '保存');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await clickMenu(r, '文章', '新建文章');
  await expect(page.getByTestId('article-row')).toHaveCount(2);
});

// ---------------------------------------------------------------------------
// 退出
// ---------------------------------------------------------------------------

test('“是否保存”还开着时按了退出：退出作罢；之后关掉最后一个窗口，程序不会莫名其妙地跟着退出', async () => {
  test.skip(process.platform !== 'darwin', '其他平台上关掉最后一个窗口，程序本来就会退出');
  const { page } = r;
  await writeArticle(r, '甲', '没保存的内容');
  await page.waitForTimeout(500);

  await r.holdMessages(true);
  await clickMenu(r, '文件', '关闭文件'); // 弹出“是否保存”，用户还没回答
  await expect.poll(async () => (await r.shownMessages()).length).toBe(1);
  await r.app.evaluate(({ app }) => app.quit()); // 这时按了 ⌘Q
  await page.waitForTimeout(300);
  expect(await windowCount(r)).toBe(1);
  expect((await r.shownMessages()).length).toBe(1); // 没有叠出第二个询问
  await r.queueAnswer(2); // 回答“取消”
  await r.holdMessages(false);
  await page.waitForTimeout(200);
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(doc(r)).toHaveText('没保存的内容');

  // 存好，关掉这个（唯一的）窗口：程序应当还在（macOS 上没有窗口也继续运行）
  await save(r);
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r)).toBe(0);
  await new Promise((res) => setTimeout(res, 600));
  const proc = r.app.process();
  expect(proc.exitCode === null && proc.signalCode === null).toBe(true);
  const opened = r.app.waitForEvent('window');
  await clickMenu(r, '窗口', '新建窗口');
  await expect((await opened).locator('.welcome')).toBeVisible();
});

test('“是否保存”不是被用户点掉的（被系统收走，返回值不是任何一个按钮）：当作取消，既不保存也不丢弃', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '没保存的内容');
  await page.waitForTimeout(500);
  const before = await readFile(r.file());

  for (const odd of [-1000, 3, 99]) {
    await r.queueAnswer(odd);
    await clickWindowClose(r);
    await page.waitForTimeout(300);
    expect(await windowCount(r)).toBe(1);
  }
  expect((await readFile(r.file())).equals(before)).toBe(true); // 没有被悄悄保存
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/); // 也没有被丢弃
  await expect(doc(r)).toHaveText('没保存的内容');
  // 窗口没有卡在“正在询问”的状态：再关一次，照常询问、照常保存
  await r.queueAnswer(0);
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  expect((await readFile(r.file())).equals(before)).toBe(false);
});

// ---------------------------------------------------------------------------
// 界面只能打开主进程交给它的路径
// ---------------------------------------------------------------------------

test('界面发起的询问框不是被用户点掉的：就算没有（正确地）指明“取消”是哪个按钮，也绝不算成点了第一个', async () => {
  const { page } = r;
  const ask = (opts: Record<string, unknown>): Promise<{ ok: boolean; value?: number }> =>
    page.evaluate(
      (o) => (window as unknown as { journalPad: { invoke: (m: string, a: unknown[]) => Promise<never> } }).journalPad.invoke('confirm', [o]),
      opts,
    );
  // 测试模式下，没有预先排好答案的询问框 = 没有人点就被收走了
  expect(await ask({ message: '永久删除？', buttons: ['永久删除', '取消'] })).toEqual({ ok: true, value: 1 });
  expect(await ask({ message: '永久删除？', buttons: ['永久删除', '取消'], cancelId: 7 })).toEqual({ ok: true, value: 1 });
  expect(await ask({ message: '永久删除？', buttons: ['永久删除', '取消'], cancelId: -1 })).toEqual({ ok: true, value: 1 });
  expect(await ask({ message: '三个按钮', buttons: ['甲', '乙', '丙'], cancelId: 1 })).toEqual({ ok: true, value: 1 });
  // 用户真的点了的，照他点的算
  await r.queueAnswer(0);
  expect(await ask({ message: '永久删除？', buttons: ['永久删除', '取消'] })).toEqual({ ok: true, value: 0 });
});

test('界面进程不能自己指定路径去新建或打开文件', async () => {
  const { page } = r;
  await sendCommand(r, 'closeFile');
  await expect(page.getByTestId('welcome-open')).toBeVisible();
  const evil = r.file('界面自己指定的.jp');
  const call = (method: string, args: unknown[]): Promise<{ ok: boolean; error?: { code: string } }> =>
    page.evaluate(
      ([m, a]) => (window as unknown as { journalPad: { invoke: (m: string, a: unknown[]) => Promise<never> } }).journalPad.invoke(m, a),
      [method, args] as const,
    );

  expect(await call('createFile', [evil, 'correct-horse-battery'])).toMatchObject({ ok: false, error: { code: 'INVALID' } });
  expect(existsSync(evil)).toBe(false);
  // 已有的文件也一样：不是用户在系统对话框里选的、也不在“最近打开”里，就不给开
  const copy = r.file('另一个.jp');
  await r.queueSave(copy);
  await page.getByTestId('welcome-new').click();
  await page.getByTestId('pw-input').fill('correct-horse-battery');
  await page.getByTestId('pw-again').fill('correct-horse-battery');
  await page.getByTestId('pw-ack').check();
  await page.getByTestId('pw-submit').click();
  await expect(page.getByTestId('workspace')).toBeVisible();
  await sendCommand(r, 'closeFile');
  await expect(page.getByTestId('welcome-open')).toBeVisible();

  expect(await call('openFile', [r.file('不存在.jp'), 'x'])).toMatchObject({ ok: false, error: { code: 'INVALID' } });
  expect(await call('startOpenFile', [r.file('不在列表里.jp')])).toMatchObject({ ok: false, error: { code: 'INVALID' } });
  await expect(page.getByTestId('dlg-open')).toHaveCount(0);
  // “最近打开”里的可以点名
  expect(await call('startOpenFile', [copy])).toMatchObject({ ok: true });
  await expect(page.getByTestId('dlg-open')).toBeVisible();
});
