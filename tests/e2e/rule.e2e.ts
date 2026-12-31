/**
 * 横线在真实应用里：打减号、点按钮，点选，按住拖走，右键，复制粘贴，选中着它用输入法打字，保存再打开。
 * 规则本身（放在哪儿、删除、粘贴的各种情形）见 tests/renderer/rule.test.ts。
 */

import { expect, test } from '@playwright/test';
import { clickOn, createFile, doc, launch, openFile, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => r.cleanup());

const rules = () => doc(r).locator('hr');

/** 正文最外层的大样：一段是它的字，横线是“――”，物体是“图”。 */
const blocks = (): Promise<string[]> =>
  doc(r).evaluate((el) => [...el.children].map((child) => (child.tagName === 'HR' ? '――' : child.tagName === 'FIGURE' ? '图' : child.textContent!)));

test('打 --- 按回车、点按钮放进来；点一下选中，按住拖走，光标本来在表格里也一样，拖到文末下面还有一行；复制粘贴；选中着它打中文，换掉的是它；保存再打开还在', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  const { keyboard, mouse } = page;
  await writeArticle(r, '横线', '第一段');
  await keyboard.press('Enter');
  await keyboard.type('---');
  await keyboard.press('Enter');
  await keyboard.type('第二段');
  await page.getByTestId('tb-rule').click();
  await keyboard.type('第三段'); // 焦点还在正文，光标在横线下面
  await expect.poll(blocks).toEqual(['第一段', '――', '第二段', '――', '第三段']);

  // 整条都点得到，不用正好点在细细的线上
  const box = (await rules().first().boundingBox())!;
  expect(box.height).toBeGreaterThan(20);
  await mouse.click(box.x + box.width - 5, box.y + 3);
  await expect(rules().first()).toHaveClass(/ProseMirror-selectednode/);

  /** 按住第 index 条横线，拖到第 to 块的左头（right：右头）松开。 */
  const drag = async (index: number, to: number, right = false): Promise<void> => {
    await page.waitForTimeout(600); // 离上一次按下够久，不算双击；也和前面的编辑分成两步撤销
    const from = (await rules().nth(index).boundingBox())!;
    const target = (await doc(r).locator(':scope > *').nth(to).boundingBox())!;
    await mouse.move(from.x + 60, from.y + from.height / 2);
    await mouse.down();
    await mouse.move(from.x + 70, from.y + 20, { steps: 3 });
    await mouse.move(target.x + (right ? target.width - 2 : 2), target.y + target.height / 2, { steps: 6 });
    await mouse.up();
  };
  const dragged = await page.evaluateHandle(() => {
    const texts: string[] = [];
    window.addEventListener('dragstart', (e) => texts.push(e.dataTransfer!.getData('text/plain')));
    return texts;
  });
  await sendCommand(r, 'insertTable'); // 放在选中的横线后面，光标在它的第一格里
  await keyboard.type('格子');
  await drag(0, 0);
  await expect.poll(blocks).toEqual(['――', '第一段', '图', '', '第二段', '――', '第三段']);
  expect(await dragged.jsonValue()).toEqual(['---']);
  await drag(1, 6, true);
  await expect.poll(blocks).toEqual(['――', '第一段', '图', '', '第二段', '第三段', '――', '']);
  await sendCommand(r, 'undo');
  await expect.poll(blocks).toEqual(['――', '第一段', '图', '', '第二段', '――', '第三段']);

  // 正文以横线开头，从标题按回车过来：光标在它下面的字前面，接着打的字不会把它换掉
  await page.getByTestId('title-input').press('Enter');
  await keyboard.type('写在');
  await expect.poll(blocks).toEqual(['――', '写在第一段', '图', '', '第二段', '――', '第三段']);

  // 点右键也是选中它；复制，粘贴到空行上（不动系统的剪贴板）
  await rules().nth(1).click({ button: 'right' });
  expect((await r.menus()).at(-1)!.find((item) => item.label === '剪切')!.enabled).toBe(true);
  await doc(r).evaluate((el) => {
    const clipboardData = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
    (window as unknown as { copied: DataTransfer }).copied = clipboardData;
  });
  await page.locator('.page-fill').click();
  await doc(r).evaluate((el) => {
    const clipboardData = (window as unknown as { copied: DataTransfer }).copied;
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  await keyboard.type('末尾');
  await expect.poll(blocks).toEqual(['――', '写在第一段', '图', '', '第二段', '――', '第三段', '――', '末尾']);

  // 选中一条，用输入法打字：字在它原来的地方，拼音不会漏到上一段去
  await rules().nth(1).click();
  const cdp = await page.context().newCDPSession(page);
  for (const text of ['x', 'xin', 'xin de']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp.send('Input.insertText', { text: '新的' });
  const now = ['――', '写在第一段', '图', '', '第二段', '新的', '第三段', '――', '末尾'];
  await expect.poll(blocks).toEqual(now);

  await save(r);
  await sendCommand(r, 'closeFile');
  await openFile(r);
  await page.getByTestId('article-row').click();
  await expect.poll(blocks).toEqual(now);
});

test('整个列表选中了用输入法打字：字留在列表里，和按字母键一样；它下面的横线、表格、段落都不动', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  const { keyboard } = page;
  const cdp = await page.context().newCDPSession(page);
  const rest = {
    横线: async () => (await keyboard.type('---'), await keyboard.press('Enter'), await keyboard.type('下面')),
    表格: async () => (await sendCommand(r, 'insertTable'), await keyboard.type('格子')),
    段落: () => keyboard.type('下面'),
  };
  for (const [title, write] of Object.entries(rest)) {
    await writeArticle(r, title, '- 第一项');
    await keyboard.press('Enter');
    await keyboard.type('第二项');
    await keyboard.press('Enter');
    await keyboard.press('Enter');
    await write();
    await clickOn(r, '第一项');
    await keyboard.press('Meta+ArrowLeft');
    await keyboard.press('Shift+ArrowDown');
    await keyboard.press('Meta+Shift+ArrowRight');
    for (const text of ['x', 'xin', 'xin de']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    await cdp.send('Input.insertText', { text: '新的' });
    await expect.poll(blocks, title).toEqual({ 横线: ['新的', '――', '下面'], 表格: ['新的', '图', ''], 段落: ['新的', '下面'] }[title]);
    expect(await doc(r).locator(':scope > ul > li').count(), title).toBe(1);
  }
});
