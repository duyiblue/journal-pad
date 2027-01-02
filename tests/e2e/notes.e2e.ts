/**
 * 批注：在真实的应用里用鼠标、键盘、输入法写，看它画在哪儿；它不改正文、不算字数、不进剪贴板；
 * 保存、强行杀掉、重新打开之后都在；正文删了又撤销，它跟着走、跟着回来。
 */
import { expect, test, type Locator } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clickMenu, clickOn, createFile, doc, DOC_END, dragOver, launch, MOD, openFile, rowTitles, save, sendCommand, spot, writeArticle, writePng, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const SEA = '风很大，海是灰蓝色的。沿着栈道走了很久，听了一下午的海浪，什么也没想。';
const LIN = '小林说，以后每年都要来一次。我说好。';

const texts = (): Promise<string[]> => r.page.getByTestId('note-text').allTextContents();
/** 正文里标着的那几段话。 */
const marked = (): Promise<string[]> => doc(r).locator('.jp-noted').allTextContents();

/** 点一下正文别处：批注写完了，输入框收起来。 */
async function leave(): Promise<void> {
  await clickOn(r, '我说好');
  await expect(r.page.getByTestId('note-input')).toHaveCount(0);
}

/** 选中 passage 这段话写一条批注。 */
async function annotate(passage: string, text: string): Promise<void> {
  await dragOver(r, passage);
  await r.page.getByTestId('tb-annotate').click();
  await expect(r.page.getByTestId('note-input')).toBeFocused();
  await r.page.keyboard.type(text);
  await leave();
}

/** 新建文件，写一篇固有时间是 2023 年 9 月 16 日的日记，保存。 */
async function diary(language: 'zh' | 'en' = 'zh'): Promise<void> {
  r = await launch({ language });
  await createFile(r);
  await writeArticle(r, '周末去了海边', SEA);
  await r.page.keyboard.press('Enter');
  await r.page.keyboard.type(LIN);
  await r.page.getByTestId('meta-inherent').click();
  await r.page.getByTestId('inherent-input').fill('2023-09-16T18:40');
  await r.page.keyboard.press('Escape');
  await save(r);
}

test('选中一段话写批注：画在那一段下面，标着时间和隔了多久；正文、字数、修改时间、历史版本都不变；存好重新打开还在', async () => {
  await diary();
  const { page } = r;
  const words = await page.getByTestId('word-count').textContent();
  const modified = await page.getByTestId('open-history').textContent();
  await annotate('听了一下午的海浪', '现在想起来，那天其实是告别。');

  expect(await marked()).toEqual(['听了一下午的海浪']);
  expect(await texts()).toEqual(['现在想起来，那天其实是告别。']);
  await expect(page.getByTestId('note-time')).toHaveText(/^\d{4}年\d+月\d+日 \d\d:\d\d$/);
  await expect(page.getByTestId('note-later')).toHaveText(/^\d+ 年( \d+ 个月)?后$/);
  // 夹在两段正文中间
  const order = await doc(r).evaluate((el) => [...el.children].map((c) => (c.classList.contains('jp-notes') ? '批注' : c.textContent!.slice(0, 3))));
  expect(order).toEqual(['风很大', '批注', '小林说']);

  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await expect(page.getByTestId('word-count')).toHaveText(words!);
  await save(r);
  await expect(page.getByTestId('open-history')).toHaveText(modified!);
  await page.getByTestId('open-history').click();
  await expect(page.getByTestId('dlg-history').locator('.history-item')).toHaveCount(1);
  await page.keyboard.press('Escape');

  // 字数统计里单独写一行
  await page.getByTestId('word-count').click();
  await expect(page.getByTestId('stat-words').locator('td').nth(1)).toHaveText(words!.replace(' 字', ''));
  await expect(page.getByTestId('stats-notes')).toHaveText('另有批注 1 条，共 14 字，不算在上面的字数里。');
  await page.keyboard.press('Escape');

  // 磁盘上没有明文
  const raw = await readFile(r.file());
  for (const secret of ['那天其实是告别', '一下午的海浪']) expect(raw.includes(Buffer.from(secret))).toBe(false);

  await r.close();
  r = await launch({ dir: r.dir });
  await openFile(r);
  await expect(doc(r).locator('.jp-noted')).toHaveText('听了一下午的海浪');
  expect(await texts()).toEqual(['现在想起来，那天其实是告别。']);
  await expect(r.page.getByTestId('save-state')).not.toHaveClass(/dirty/);
});

test('只用键盘和输入法写：Esc 回到正文，光标在那段话后面，接着打的字不会把它换掉；批注里的撤销只管批注', async () => {
  await diary();
  const { page } = r;
  // 快捷键 ⌥⌘M 在菜单上；页面自己不处理，也不拦，焦点在正文里时也一样
  const items = await r.app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!
      .items.find((item) => item.label === '插入')!
      .submenu!.items.map((item) => [item.label, item.accelerator ?? null]),
  );
  expect(items).toContainEqual(['批注', 'CmdOrCtrl+Alt+M']);
  await page.evaluate(() => window.addEventListener('keydown', (e) => e.code === 'KeyM' && (document.title = e.defaultPrevented ? '被拦下' : '放行')));
  await dragOver(r, '每年都要来一次');
  await page.keyboard.press(`${MOD}+Alt+m`);
  expect(await page.title()).toBe('放行');
  await sendCommand(r, 'annotate');
  const input = page.getByTestId('note-input');
  await expect(input).toBeFocused();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'hou', selectionStart: 3, selectionEnd: 3 });
  await page.keyboard.press('Escape'); // 选词的时候按 Esc 是取消选词，不是写完
  await expect(input).toBeVisible();
  await cdp.send('Input.imeSetComposition', { text: 'houlai', selectionStart: 6, selectionEnd: 6 });
  await cdp.send('Input.insertText', { text: '后来' });
  await page.keyboard.type('只来过这一次。');
  await page.keyboard.press('Enter');
  await page.keyboard.type('写错了');
  await expect(input).toHaveValue('后来只来过这一次。\n写错了');
  for (let i = 0; i < 12; i++) await page.keyboard.press(`${MOD}+z`); // 撤销到底，再多按几次：正文一个字都不动
  await expect(input).toHaveValue('');
  await expect(doc(r).locator('p')).toHaveText([SEA, LIN]);
  await page.keyboard.type('后来只来过这一次。');
  await page.keyboard.press('Escape');
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('（真的）');
  await expect(doc(r).locator('p').nth(1)).toHaveText('小林说，以后每年都要来一次（真的）。我说好。');
  expect(await marked()).toEqual(['每年都要来一次']);
  expect(await texts()).toEqual(['后来只来过这一次。']);
  // 全选了来写，批的是整篇；写完接着打字，也不会把整篇换掉
  await page.keyboard.press(`${MOD}+a`);
  await sendCommand(r, 'annotate');
  await page.keyboard.type('写得很平静。');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notes-entry').getByTestId('note-text')).toHaveText('写得很平静。');
  await page.keyboard.type('完');
  await expect(doc(r).locator('p')).toHaveText([SEA, '小林说，以后每年都要来一次（真的）。我说好。完']);
  // 一个字都没写就走开：不留下
  await dragOver(r, '沿着栈道');
  await clickMenu(r, '插入', '批注');
  await expect(input).toBeFocused();
  await page.keyboard.press(`${MOD}+Enter`);
  await expect(page.getByTestId('note')).toHaveCount(2);
});

test('图片还没放好就去写批注：图片放好了也不把光标抢走，接着打的字还在批注里', async () => {
  await diary();
  const { page } = r;
  const path = join(r.dir, 'a.png');
  await writePng(path, 200, 120, (x) => [x, 120, 160]);
  // 量图片大小的那一步先停住，要它放好时再放行
  await page.evaluate(() => {
    const real = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      HTMLImageElement.prototype.decode = real;
      await new Promise<void>((resolve) => ((window as unknown as { __arrive: () => void }).__arrive = resolve));
      return real.call(this);
    };
  });
  await clickOn(r, '我说好');
  await r.queueImages([path]);
  await page.getByTestId('tb-image').click();
  await expect(page.locator('.jp-pending')).toHaveCount(1);
  await page.getByTestId('tb-annotate').click();
  await page.keyboard.type('写到');
  await page.evaluate(() => (window as unknown as { __arrive: () => void }).__arrive());
  await expect(doc(r).locator('.jp-image img')).toHaveAttribute('src', /^blob:/);
  await page.keyboard.type('一半');
  await expect(page.getByTestId('note-input')).toHaveValue('写到一半');
});

test('再批一条、修改、删除；写到一半去点下面的按钮，那一下不会点空', async () => {
  await diary();
  const { page } = r;
  await annotate('听了一下午的海浪', '第一次读');
  const first = page.getByTestId('note').first();
  await first.hover();
  await expect(doc(r).locator('.jp-noted-hot')).toHaveText('听了一下午的海浪'); // 指着批注，它批的那段话亮起来
  await page.getByTestId('note-again').click();
  await page.keyboard.type('第二次读');
  await leave();
  await annotate('每年都要来一次', '后来没有');
  expect(await texts()).toEqual(['第一次读', '第二次读', '后来没有']);

  // 上面开着一个空的输入框，直接去点下面那条的“再批一条”：输入框收起来，下面的东西往上移，但这一下照样算数
  await first.hover();
  await page.getByTestId('note-again').first().click();
  await expect(page.getByTestId('note-input')).toBeFocused();
  const last = page.getByTestId('note').last();
  await last.hover();
  const button = (await last.getByTestId('note-again').boundingBox())!;
  await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(60);
  await page.mouse.up();
  await expect(page.getByTestId('note-input')).toBeFocused();
  await page.keyboard.type('接着写在这里');
  await leave();
  expect(await texts()).toEqual(['第一次读', '第二次读', '后来没有', '接着写在这里']);

  await first.hover();
  await first.getByTestId('note-edit').click();
  await expect(page.getByTestId('note-input')).toHaveValue('第一次读');
  await page.keyboard.type('，在火车上');
  await page.getByTestId('note-done').click();
  await expect(page.getByTestId('note-text').first()).toHaveText('第一次读，在火车上');

  // 删除要先问；答“取消”就不删。把字删空了再走开，也是先问
  await first.hover();
  await first.getByTestId('note-delete').click();
  await expect.poll(async () => (await r.shownMessages()).at(-1)?.message).toBe('删除这条批注？');
  await expect(page.getByTestId('note')).toHaveCount(4);
  await first.hover();
  await first.getByTestId('note-edit').click();
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press('Backspace');
  await r.queueAnswer(0);
  await leave();
  await expect(page.getByTestId('note')).toHaveCount(3);
  expect(await texts()).toEqual(['第二次读', '后来没有', '接着写在这里']);
});

test('光标、选字、复制都只管正文：方向键越过批注，拖选不把它选进去，剪贴板里没有它；批注里的字也能单独选中复制', async () => {
  await diary();
  const { page } = r;
  await annotate('听了一下午的海浪', '夹在中间的批注');
  const clipboard = (): Promise<string> => r.app.evaluate(({ clipboard: c }) => c.readText());

  const end = await spot(r, '什么也没想。');
  await page.mouse.click(end.right, end.y);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('【');
  await expect(doc(r).locator('p').nth(1)).toHaveText(`【${LIN}`);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace'); // 段首再按一次：和上一段并成一段
  await expect(doc(r).locator('p')).toHaveText([`${SEA}${LIN}`]);
  expect(await marked()).toEqual(['听了一下午的海浪']);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('p')).toHaveCount(2);

  // 用输入法在那段话中间打字：字进得去，还是那段话
  const cdp = await page.context().newCDPSession(page);
  const inside = await spot(r, '听了一下午');
  await page.mouse.click(inside.right, inside.y);
  await cdp.send('Input.imeSetComposition', { text: 'zheng', selectionStart: 5, selectionEnd: 5 });
  await cdp.send('Input.imeSetComposition', { text: 'zhengzheng', selectionStart: 10, selectionEnd: 10 });
  await cdp.send('Input.insertText', { text: '整整' });
  await expect(doc(r).locator('p').first()).toHaveText(SEA.replace('听了一下午', '听了一下午整整'));
  expect((await marked()).join('')).toBe('听了一下午整整的海浪');
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('p').first()).toHaveText(SEA);

  const from = await spot(r, '什么也没想');
  const to = await spot(r, '小林说');
  await page.mouse.move(from.left, from.y);
  await page.mouse.down();
  await page.mouse.move(to.mid, to.y, { steps: 6 });
  await page.mouse.move(to.right, to.y, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.press(`${MOD}+c`);
  await expect.poll(clipboard).toBe('什么也没想。\n\n小林说');
  const html = await doc(r).evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/html');
  });
  expect(html).toContain('小林说');
  expect(html).not.toContain('批注');
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press(`${MOD}+c`);
  await expect.poll(clipboard).toBe(`${SEA}\n\n${LIN}`);

  await page.getByTestId('note-text').click({ clickCount: 3 });
  await page.keyboard.press(`${MOD}+c`);
  await expect.poll(async () => (await clipboard()).trim()).toBe('夹在中间的批注');
  await page.keyboard.type('zz'); // 焦点已经不在正文里：这几个字哪儿也不去
  await expect(doc(r).locator('p')).toHaveText([SEA, LIN]);
  // 右键也不归正文管：不弹出正文的菜单（真的点右键，会弹出系统自己的菜单，挡住后面的操作）
  const menus = async (): Promise<number> => (await r.menus()).length;
  const rightClick = (on: Locator): Promise<void> =>
    on.evaluate((el) => {
      const { left, top } = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: left + 9, clientY: top + 9 }));
    });
  await rightClick(doc(r).locator('p').first());
  await expect.poll(menus).toBe(1);
  await rightClick(page.getByTestId('note-text'));
  await page.waitForTimeout(150);
  expect(await menus()).toBe(1);
});

test('批的是最后一段：批注紧挨在它下面，移到末尾、往下选字的按键照常走得动；接着往下写，批注还在原来那段下面', async () => {
  await diary();
  const { page } = r;
  await annotate('每年都要来一次', '后来没有');
  /** 从上到下：每一段的开头几个字，和批注。 */
  const order = (): Promise<string[]> =>
    page.locator('.page').evaluate((el) => [...el.querySelectorAll('.jp-doc p, .jp-notes')].map((x) => (x.classList.contains('jp-notes') ? '批注' : x.textContent!.slice(0, 3))));
  expect(await order()).toEqual(['风很大', '小林说', '批注']);
  const last = (await doc(r).locator('p').nth(1).boundingBox())!;
  const below = (await page.getByTestId('notes-passage').boundingBox())!;
  expect(below.y - last.y - last.height).toBeLessThan(12);

  await clickOn(r, '灰蓝色');
  await page.keyboard.press(DOC_END);
  await page.keyboard.type('完');
  await expect(doc(r).locator('p').nth(1)).toHaveText(`${LIN}完`);
  await page.keyboard.press('Backspace');
  const picked = (): Promise<string> => page.evaluate(() => getSelection()!.toString());
  const from = await spot(r, '以后');
  await page.mouse.click(from.left, from.y);
  await page.keyboard.press(`Shift+${DOC_END}`);
  expect(await picked()).toBe('以后每年都要来一次。我说好。');
  if (process.platform === 'darwin') {
    await page.mouse.click(from.left, from.y);
    await page.keyboard.press('Shift+ArrowDown');
    expect(await picked()).toBe('以后每年都要来一次。我说好。');
  }

  await page.keyboard.press(DOC_END);
  await page.keyboard.press('Enter');
  await page.keyboard.type('又写了一段。');
  expect(await order()).toEqual(['风很大', '小林说', '批注', '又写了']);
  expect(await texts()).toEqual(['后来没有']);
});

test('把批的那段话删掉：批注挪到文末，写明批的是哪句；撤销，它回到原处；剪切、粘贴到别处，它跟过去。批整篇的也在文末', async () => {
  await diary();
  const { page } = r;
  await annotate('听了一下午的海浪', '想法');
  await page.getByTestId('tb-annotate').click(); // 光标在正文里，什么都没选
  await page.keyboard.type('写得真平静');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notes-entry')).toContainText('整篇');
  await expect(page.getByTestId('notes-entry').getByTestId('note-text')).toHaveText('写得真平静');

  await dragOver(r, '听了一下午的海浪');
  await page.keyboard.press('Backspace');
  await expect(doc(r).locator('.jp-notes')).toHaveCount(0);
  await expect(page.getByTestId('notes-gone')).toContainText('原文里已经没有这段话了：“听了一下午的海浪”');
  await expect(page.getByTestId('notes-gone').getByTestId('note-text')).toHaveText('想法');
  await page.keyboard.press(`${MOD}+z`);
  await expect(page.getByTestId('notes-gone')).toHaveCount(0);
  await expect(doc(r).locator('.jp-notes').getByTestId('note-text')).toHaveText('想法');
  expect(await marked()).toEqual(['听了一下午的海浪']);

  // 给其中两个字也写一条，把这两个字剪切、粘贴到下一段；再把整段剪切、粘贴到最后
  await clickOn(r, '我说好'); // 撤销之后那句话还选着：在选中的字上按下鼠标是拖动它，不是重新选
  await annotate('海浪', '只说这两个字');
  await dragOver(r, '海浪');
  await page.keyboard.press(`${MOD}+x`);
  await expect(page.getByTestId('notes-gone').getByTestId('note-text')).toHaveText('只说这两个字');
  const end = await spot(r, '我说好');
  await page.mouse.click(end.right, end.y);
  await page.keyboard.press(`${MOD}+v`);
  await expect(doc(r).locator('p').nth(1)).toHaveText('小林说，以后每年都要来一次。我说好海浪。');
  await expect(page.getByTestId('notes-gone')).toHaveCount(0);
  expect(await marked()).toEqual(['听了一下午的', '海浪']);
  await doc(r).locator('p').first().click({ clickCount: 3 });
  await page.keyboard.press(`${MOD}+x`);
  await expect(page.getByTestId('notes-gone').getByTestId('note-text')).toHaveText('想法');
  await page.keyboard.press(DOC_END);
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${MOD}+v`);
  await expect(page.getByTestId('notes-gone')).toHaveCount(0);
  expect(await marked()).toEqual(['海浪', '听了一下午的']);
});

test('两处一样的话，批的那一处剪下来贴到另一处后面，再撤销两次：批注回到原来那一处，不落到另一处上', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '重复', '甲乙甲乙');
  await dragOver(r, '甲乙');
  await page.getByTestId('tb-annotate').click();
  await page.keyboard.type('前一个');
  await page.keyboard.press('Escape');
  /** 标着的那两个字前面有几个字；没有标着的就是 null。 */
  const at = (): Promise<number | null> =>
    doc(r).evaluate((el) => {
      const mark = el.querySelector('.jp-noted');
      if (!mark) return null;
      const range = document.createRange();
      range.setStart(el.querySelector('p')!, 0);
      range.setEndBefore(mark);
      return range.toString().length;
    });
  expect(await at()).toBe(0);
  await dragOver(r, '甲乙');
  await page.keyboard.press(`${MOD}+x`);
  await expect(page.getByTestId('notes-gone')).toHaveCount(1);
  await page.keyboard.press(DOC_END);
  await page.keyboard.press(`${MOD}+v`);
  await expect(doc(r).locator('p').first()).toHaveText('甲乙甲乙');
  await expect.poll(at).toBe(2);
  await page.keyboard.press(`${MOD}+z`);
  await expect(page.getByTestId('notes-gone')).toHaveCount(1);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('p').first()).toHaveText('甲乙甲乙');
  await expect.poll(at).toBe(0);
  await sendCommand(r, 'redo');
  await sendCommand(r, 'redo');
  await expect.poll(at).toBe(2);
});

test('只写了批注、还没保存就被强行杀掉：重新打开，恢复回来', async () => {
  await diary();
  await annotate('听了一下午的海浪', '没来得及保存');
  await r.page.waitForTimeout(1500); // 等它写进恢复日志
  await r.kill();
  r = await launch({ dir: r.dir });
  await openFile(r);
  await r.page.getByTestId('recovery-apply').click();
  await expect(r.page.getByTestId('note-text')).toHaveText('没来得及保存');
  expect(await marked()).toEqual(['听了一下午的海浪']);
  await expect(r.page.getByTestId('save-state')).toHaveClass(/dirty/);
});

test('收起批注只看原文，重新打开软件还是收着；列表里有记号，侧边栏能只列有批注的；搜得到，点开就标出来', async () => {
  await diary();
  const { page } = r;
  await annotate('听了一下午的海浪', '其实是告别');
  await writeArticle(r, '另一篇', '海在这里');
  await save(r);
  await expect(page.getByTestId('row-notes')).toHaveText('1');
  await page.getByTestId('nav-noted').click();
  await expect.poll(() => rowTitles(r)).toEqual(['周末去了海边']);
  await page.getByTestId('article-row').click();

  await page.getByTestId('notes-toggle').click();
  await expect(page.getByTestId('note')).toHaveCount(0);
  await expect(doc(r).locator('.jp-noted')).toHaveCount(0);
  await expect(page.getByTestId('notes-toggle')).toHaveText('批注 1');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await page.waitForTimeout(700); // 偏好过一会儿才写进配置
  await r.close();
  r = await launch({ dir: r.dir });
  await openFile(r);
  await r.page.getByTestId('article-row').filter({ hasText: '周末去了海边' }).click();
  await expect(r.page.getByTestId('notes-toggle')).toBeVisible();
  await expect(r.page.getByTestId('note')).toHaveCount(0);

  // 批注收着，搜它里面的字：找得到，点开就显示出来，并且标着
  await r.page.getByTestId('search-input').fill('告别');
  await expect(r.page.getByTestId('search-summary')).toHaveText('找到 1 篇，批注共 1 处');
  await expect(r.page.getByTestId('article-row')).toContainText('批注其实是告别');
  await r.page.getByTestId('article-row').click();
  await expect(r.page.getByTestId('find-count')).toHaveText('1 / 1');
  await expect(r.page.getByTestId('note-text').locator('.jp-find-active')).toHaveText('告别');
});

test('批图片；右键菜单按有没有选中写明批的是哪里；回收站里只能看', async () => {
  await diary();
  const { page } = r;
  const path = join(r.dir, 'a.png');
  await writePng(path, 200, 120, (x) => [x, 120, 160]);
  await clickOn(r, '我说好');
  await r.queueImages([path]);
  await page.getByTestId('tb-image').click();
  await expect(doc(r).locator('.jp-image img')).toHaveAttribute('src', /^blob:/);
  const items = async (): Promise<string[]> => (await r.menus()).at(-1)!.filter((i) => i.command === 'annotate').map((i) => i.label);
  await doc(r).locator('.jp-image').click({ button: 'right' });
  await expect.poll(items).toEqual(['批注这段话…']);
  await sendCommand(r, 'annotate');
  await expect(page.getByTestId('note-input')).toBeFocused();
  await page.keyboard.type('照片里的人已经搬走了');
  await page.keyboard.press('Escape');
  await expect(doc(r).locator('.jp-image')).toHaveClass(/jp-noted/);
  await page.keyboard.type('x'); // 图片没有还选着：打字不会把它换掉
  await expect(doc(r).locator('.jp-image')).toHaveCount(1);
  await page.keyboard.press('Backspace');
  const at = await spot(r, '灰蓝色');
  await page.mouse.click(at.mid, at.y, { button: 'right' });
  await expect.poll(items).toEqual(['批注整篇文章…']);

  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await page.getByTestId('article-row').click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await expect(page.getByTestId('note-text')).toHaveText('照片里的人已经搬走了');
  await page.getByTestId('note').hover();
  await expect(page.locator('.jp-note-tools')).toHaveCount(0);
  await expect(page.getByTestId('tb-annotate')).toBeDisabled();
});

test('窗口最窄、放大到 300%：批注不把纸面撑宽；英文界面', async () => {
  await diary('en');
  const { page } = r;
  await annotate('听了一下午的海浪', 'Looking back, that was a goodbye. Averyveryveryveryveryveryveryverylongword.');
  await expect(page.getByTestId('note-later')).toHaveText(/^\d+ years(, \d+ months?)? later$/);
  await expect(page.getByTestId('notes-toggle')).toHaveText('1 note');
  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 700));
  for (let i = 0; i < 7; i++) await page.getByTestId('zoom-in').click();
  await expect(page.getByTestId('zoom-value')).toHaveText('300%');
  const box = await page.getByTestId('editor-scroll').evaluate((el) => {
    const right = el.querySelector('.page-body')!.getBoundingClientRect().right;
    return { sideways: el.scrollWidth - el.clientWidth, sticksOut: [...el.querySelectorAll('.jp-notes *')].filter((x) => x.getBoundingClientRect().right > right + 1).length };
  });
  expect(box).toEqual({ sideways: 0, sticksOut: 0 });
});
