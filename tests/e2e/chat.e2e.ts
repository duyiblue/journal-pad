/**
 * 聊天记录在真实应用里：插入面板，写起来（回车、Tab、输入法），气泡画在哪一边，点气泡旁边的空白，菜单和右键菜单，
 * 复制粘贴，保存再打开、崩溃恢复、历史版本的预览，只读，窄窗口和放大。
 * 规则本身（回车、退格、各种粘贴、菜单上的每一项）见 tests/renderer/chat.test.ts；所有物体共同的规则见 figures.e2e.ts。
 */

import { expect, test, type Locator } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFile, doc, launch, openFile, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
let r2: Running | undefined;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(async () => {
  await r.cleanup();
  await r2?.cleanup();
  r2 = undefined;
});

const END = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End';

const message = (run: Running, index: number): Locator => doc(run).locator('[data-jp-chat-message]').nth(index);
const nameOf = (run: Running): Locator => doc(run).locator('[data-jp-chat-name]').first();

/**
 * 正文最外层的大样：“p:文字”；一段聊天记录写成“名字: <对方说的 >我说的 #题注”。
 */
function blocks(run: Running): Promise<string[]> {
  return doc(run).evaluate((el) =>
    [...el.children]
      .filter((child) => !child.classList.contains('ProseMirror-gapcursor'))
      .map((child) => {
        if (child.tagName !== 'FIGURE') return `p:${child.textContent}`;
        const messages = [...child.querySelectorAll('[data-jp-chat-message]')].map((m) => (m.getAttribute('data-side') === 'me' ? '>' : '<') + m.textContent);
        const caption = child.querySelector('figcaption')!.textContent;
        return `${child.querySelector('[data-jp-chat-name]')!.textContent}: ${[...messages, ...(caption ? [`#${caption}`] : [])].join(' ')}`;
      }),
  );
}

/** 插入一段聊天记录并写好：名字，一条条消息（“<”对方说的，“>”我说的）。写完光标在最后一条的末尾。 */
async function insertChat(run: Running, name: string, ...lines: string[]): Promise<void> {
  const { page } = run;
  await page.getByTestId('tb-chat').click();
  const sides = lines.map((l) => (l.startsWith('>') ? 'me' : 'them'));
  // 面板上本来排着一来一回两条：再加上要的，去掉原来那两条
  for (const side of sides) await page.getByTestId(`chat-add-${side}`).click();
  for (let i = 0; i < 2; i++) await page.getByTestId('chat-remove-0').click();
  await page.getByTestId('chat-insert').click();
  await page.keyboard.insertText(name);
  for (const line of lines) {
    await page.keyboard.press('Enter');
    if (line.length > 1) await page.keyboard.insertText(line.slice(1));
  }
}

/** 光标放到这一条（这一段）的末尾，等编辑器自己的选区真的到了那里（页面报告光标挪动要慢一拍）。 */
async function caretAtEnd(run: Running, block: Locator): Promise<void> {
  await block.click();
  await run.page.keyboard.press(END);
  await expect
    .poll(() =>
      doc(run).evaluate((el) => {
        const { $head } = (el as unknown as { editor: { state: { selection: { $head: { parentOffset: number; parent: { content: { size: number } } } } } } }).editor.state.selection;
        return $head.parentOffset === $head.parent.content.size;
      }),
    )
    .toBe(true);
}

type Clip = { html: string; text: string };

/** 复制选中的内容，拿到编辑器放上剪贴板的东西（不碰系统剪贴板）。 */
const copy = (run: Running): Promise<Clip> =>
  doc(run).evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return { html: data.getData('text/html'), text: data.getData('text/plain') };
  });

const paste = (run: Running, clip: Clip): Promise<void> =>
  doc(run).evaluate((el, c) => {
    const data = new DataTransfer();
    data.setData('text/html', c.html);
    data.setData('text/plain', c.text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, clip);

// ---------------------------------------------------------------------------

test('插入面板排好几条、各是谁说的；填名字，回车写下一条，Tab 换人，⇧回车换行，空着的最后一条上回车接着写正文；题注；保存再打开一样', async () => {
  const { page } = r;
  await writeArticle(r, '约饭', '晚上和小林吃饭。');
  await page.getByTestId('tb-chat').click();
  // 本来是一来一回两条；再加一条我说的，把第一条点成我说的、又点回来
  await page.getByTestId('chat-add-me').click();
  const first = page.getByTestId('chat-row-0');
  await first.locator('.chat-bubble').click();
  await expect(first).toHaveAttribute('data-side', 'me');
  await first.locator('.chat-bubble').click();
  await expect(first).toHaveAttribute('data-side', 'them');
  await expect(page.getByTestId('chat-insert')).toHaveText('插入 3 条消息');
  await page.getByTestId('chat-insert').click();
  await expect.poll(() => blocks(r)).toEqual(['p:晚上和小林吃饭。', ': < > >', 'p:']);
  // 空着的名字、消息里写着提示
  await expect(nameOf(r)).toHaveAttribute('data-placeholder', '对方的名字');
  await expect(message(r, 0)).toHaveAttribute('data-placeholder', '对方说…');
  await expect(message(r, 1)).toHaveAttribute('data-placeholder', '我说…');

  // 光标已经在名字里：一路回车写下去
  await page.keyboard.type('小林');
  await page.keyboard.press('Enter');
  await page.keyboard.type('到了吗');
  await page.keyboard.press('Enter');
  await page.keyboard.type('还有两站');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab'); // 第三条换成对方说的
  await page.keyboard.type('不急');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('我先点菜');
  await page.keyboard.press('Enter'); // 自己加出来的第四条，还是对方说的；换成我
  await page.keyboard.press('Tab');
  await page.keyboard.type('都行');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('吃的是鱼。');
  const written = ['p:晚上和小林吃饭。', '小林: <到了吗 >还有两站 <不急我先点菜 >都行', 'p:吃的是鱼。'];
  await expect.poll(() => blocks(r)).toEqual(written);

  // 对方的气泡靠左，我的靠右，名字在最上面
  const panel = (await doc(r).locator('.jp-chat-panel').boundingBox())!;
  const bubble = async (i: number): Promise<{ left: number; right: number }> => {
    const box = (await message(r, i).locator('.jp-bubble').boundingBox())!;
    return { left: box.x - panel.x, right: panel.x + panel.width - box.x - box.width };
  };
  const [theirs, mine] = [await bubble(0), await bubble(1)];
  expect(theirs.left).toBeLessThan(20);
  expect(theirs.right).toBeGreaterThan(100);
  expect(Math.abs(mine.right - theirs.left)).toBeLessThan(1);
  expect((await nameOf(r).boundingBox())!.y).toBeCloseTo(panel.y, 0);

  // 题注：光标在里面时露出“添加题注”
  await message(r, 0).click();
  await doc(r).locator('figcaption').click();
  await page.keyboard.type('路上');
  written[1] += ' #路上';
  await expect.poll(() => blocks(r)).toEqual(written);
  await save(r);
  await sendCommand(r, 'closeFile');
  await expect(page.locator('.welcome')).toBeVisible();
  await openFile(r);
  await page.getByTestId('article-row').first().click();
  await expect.poll(() => blocks(r)).toEqual(written);
});

test('输入法：在空着的名字、消息里组合输入，按回车写到下一条接着组合，拼音阶段不被打断', async () => {
  const { page } = r;
  await writeArticle(r, '输入法', '');
  await insertChat(r, '', '<', '>');
  await nameOf(r).click();
  const cdp = await page.context().newCDPSession(page);
  const compose = async (pinyin: string[], text: string): Promise<void> => {
    for (const p of pinyin) await cdp.send('Input.imeSetComposition', { text: p, selectionStart: p.length, selectionEnd: p.length });
    await cdp.send('Input.insertText', { text });
  };
  await compose(['x', 'xiao', 'xiao lin'], '小林');
  await page.keyboard.press('Enter');
  await compose(['d', 'dao', 'dao le ma'], '到了吗');
  await page.keyboard.press('Enter');
  await compose(['z', 'zai'], '在');
  await compose(['l', 'lu shang'], '路上');
  await page.keyboard.press('Enter');
  await compose(['m', 'ma shang'], '马上');
  await expect.poll(() => blocks(r)).toEqual(['小林: <到了吗 >在路上 >马上', 'p:']);
});

test('鼠标：点气泡旁边的空白，光标就在这一条里；左上角的小方块选中整段；拖角改宽度，再窄也放得下几个字', async () => {
  const { page } = r;
  await writeArticle(r, '鼠标', '');
  await insertChat(r, '小林', '<到了吗', '>还有两站', '<好');
  const panel = (await doc(r).locator('.jp-chat-panel').boundingBox())!;
  /** 点第 index 条那一行里靠左（右）边的空白，再打一个字，看字落在哪儿。 */
  const typeBeside = async (index: number, side: 'left' | 'right', text: string): Promise<void> => {
    const row = (await message(r, index).boundingBox())!;
    await page.mouse.click(side === 'left' ? panel.x + 20 : panel.x + panel.width - 20, row.y + row.height / 2);
    await page.keyboard.type(text);
  };
  await typeBeside(0, 'right', '？');
  await typeBeside(1, 'left', '我');
  await expect.poll(() => blocks(r)).toEqual(['小林: <到了吗？ >我还有两站 <好', 'p:']);

  await doc(r).locator('.jp-chat').hover();
  await doc(r).locator('.jp-grip').click();
  const figure = doc(r).locator('.jp-figure');
  await expect(figure).toHaveClass(/ProseMirror-selectednode/);
  await page.getByTestId('tb-align-left').click();
  const corner = (await figure.locator('.jp-handle-se').boundingBox())!;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x - 200, corner.y, { steps: 4 });
  await page.mouse.move(corner.x - 600, corner.y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await doc(r).locator('.jp-chat').boundingBox())!.width)).toBe(160);
  await page.keyboard.press('Backspace');
  await expect.poll(() => blocks(r)).toEqual(['p:']);
});

test('光标在聊天记录里时，工具栏按钮和右键菜单里是消息的操作；列表、两端对齐是灰的', async () => {
  const { page } = r;
  await writeArticle(r, '菜单', '');
  await insertChat(r, '小林', '<到了吗', '>还有两站');
  await expect(page.getByTestId('tb-chat')).toHaveClass(/on/);
  await expect(page.getByTestId('tb-bullet')).toBeDisabled();
  await expect(page.getByTestId('tb-align-justify')).toBeDisabled();
  await page.getByTestId('tb-chat').click();
  await page.getByTestId('chat-themAbove').click();
  await page.keyboard.type('人呢');
  await expect.poll(() => blocks(r)).toEqual(['小林: <到了吗 <人呢 >还有两站', 'p:']);

  await message(r, 2).locator('.jp-bubble').click({ button: 'right' });
  const menu = (await r.menus()).at(-1)!;
  const item = (label: string) => menu.find((i) => i.label === label)!;
  expect(menu.map((i) => i.label)).toEqual(expect.arrayContaining(['在上方插入对方的消息', '在下方插入我的消息', '换成另一方说的', '删除消息', '删除聊天记录']));
  await sendCommand(r, item('换成另一方说的').command!);
  await sendCommand(r, item('在下方插入我的消息').command!);
  await expect.poll(() => blocks(r)).toEqual(['小林: <到了吗 <人呢 <还有两站 >', 'p:']);
  await page.keyboard.type('来了');
  await expect.poll(() => blocks(r)).toEqual(['小林: <到了吗 <人呢 <还有两站 >来了', 'p:']);

  // 在名字里点右键：只有“在下方插入”能用
  await nameOf(r).click({ button: 'right' });
  const onName = (await r.menus()).at(-1)!;
  expect(onName.filter((i) => i.command?.startsWith('chat:') && i.enabled).map((i) => i.label)).toEqual(['在下方插入对方的消息', '在下方插入我的消息', '删除聊天记录']);
  await sendCommand(r, 'chat:deleteChat');
  await expect.poll(() => blocks(r)).toEqual(['p:']);
});

test('复制粘贴：剪贴板里的文字写明是谁说的；几条消息粘贴到正文里是一段新的聊天记录，粘贴回来还是一条一条的；整段粘贴在消息里，放到它后面', async () => {
  const { page } = r;
  await writeArticle(r, '复制', '开头');
  await insertChat(r, '小林', '<到了吗', '>还有两站');
  const one = '小林: <到了吗 >还有两站';
  // 从第一条开头选到第二条末尾
  await message(r, 0).locator('.jp-bubble').click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press(`Shift+${END}`);
  await expect.poll(async () => (await copy(r)).text).toBe('小林：到了吗\n我：还有两站');
  const lines = await copy(r);
  await caretAtEnd(r, message(r, 1).locator('.jp-bubble'));
  await paste(r, lines);
  await expect.poll(() => blocks(r)).toEqual(['p:开头', `${one} <到了吗 >还有两站`, 'p:']);
  await sendCommand(r, 'undo');
  await expect.poll(() => blocks(r)).toEqual(['p:开头', one, 'p:']);
  await caretAtEnd(r, doc(r).locator('p').first());
  await paste(r, lines);
  await expect.poll(() => blocks(r)).toEqual(['p:开头', ': <到了吗 >还有两站', one, 'p:']);
  await sendCommand(r, 'undo');
  await expect.poll(() => blocks(r)).toEqual(['p:开头', one, 'p:']);

  // 选中整段复制，粘贴到它自己的一条消息里
  await doc(r).locator('.jp-chat').hover();
  await doc(r).locator('.jp-grip').click();
  const whole = await copy(r);
  expect(whole.text).toBe('小林：到了吗\n我：还有两站');
  await caretAtEnd(r, message(r, 0).locator('.jp-bubble'));
  await paste(r, whole);
  await expect.poll(() => blocks(r)).toEqual(['p:开头', one, one, 'p:']);

  // 别处复制的几段文字：都写进这一条
  await caretAtEnd(r, message(r, 1).locator('.jp-bubble'));
  await paste(r, { html: '<h2>标题</h2><ul><li>甲</li><li>乙</li></ul>', text: '标题\n甲\n乙' });
  await expect.poll(() => message(r, 1).locator('br').count()).toBe(2);
  await expect(message(r, 1)).toHaveText('还有两站标题甲乙');
});

test('磁盘上没有明文；没保存就被强行杀掉，重新打开时恢复；历史版本里照样画成气泡；回收站里改不了', async () => {
  await writeArticle(r, '崩溃之前', '上面');
  await save(r);
  await insertChat(r, '小林', '<独一无二的一句话', '>');
  const recovery = join(r.userData, 'recovery');
  await expect
    .poll(async () => (await readdir(recovery).catch(() => [] as string[])).filter((n) => n.endsWith('.jpj')).length)
    .toBe(1);
  const secret = Buffer.from('独一无二的一句话');
  for (const name of await readdir(recovery)) expect((await readFile(join(recovery, name))).includes(secret)).toBe(false);
  await r.kill();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await r2.page.getByTestId('recovery-apply').click();
  await r2.page.getByTestId('article-row').first().click();
  const want = ['p:上面', '小林: <独一无二的一句话 >', 'p:'];
  await expect.poll(() => blocks(r2!)).toEqual(want);
  await save(r2);
  expect((await readFile(r2.file())).includes(secret)).toBe(false);

  // 历史版本：先存一版别的，再看上一版
  await doc(r2).locator('p').first().click();
  await r2.page.keyboard.type('，改过');
  await save(r2);
  await r2.page.getByTestId('open-history').click();
  const history = r2.page.getByTestId('dlg-history');
  await history.locator('.history-item[data-kind="version"]').first().click();
  await expect(history.locator('.jp-bubble')).toHaveText(['独一无二的一句话', '']);
  await r2.page.keyboard.press('Escape');

  // 回收站里：回车、Tab、打字都不起作用，空着的消息里也没有提示，右键菜单里没有它的操作
  const before = await blocks(r2);
  await sendCommand(r2, 'trashArticle');
  await r2.page.getByTestId('nav-trash').click();
  await r2.page.getByTestId('article-row').first().click();
  await expect(r2.page.getByTestId('trash-banner')).toBeVisible();
  await message(r2, 0).locator('.jp-bubble').click();
  for (const key of ['Enter', 'Tab', 'Backspace', 'x']) await r2.page.keyboard.press(key);
  expect(await blocks(r2)).toEqual(before);
  expect(await message(r2, 1).locator('.jp-bubble').evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none');
  await message(r2, 0).locator('.jp-bubble').click({ button: 'right' });
  expect((await r2.menus()).at(-1)!.some((i) => i.command?.startsWith('chat:'))).toBe(false);
  await expect(r2.page.getByTestId('tb-chat')).toBeDisabled();
});

test('窄窗口、放大到 300%：聊天记录不超出正文那一栏，气泡不超出聊天记录，页面不用横着滚', async () => {
  const { page } = r;
  await writeArticle(r, '宽的', '');
  await insertChat(r, '小林', `<${'很长很长的一句话'.repeat(12)}`, `>${'abcdefghij'.repeat(12)}`);
  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 700));
  for (let i = 0; i < 9; i++) await page.getByTestId('zoom-in').click();
  await expect(page.getByTestId('zoom-value')).toHaveText('300%');
  const fits = await page.evaluate(() => {
    const within = (inner: Element, outer: Element): boolean => {
      const [a, b] = [inner.getBoundingClientRect(), outer.getBoundingClientRect()];
      return a.left >= b.left - 1 && a.right <= b.right + 1;
    };
    /** 气泡里的字没有伸到气泡外面。 */
    const wraps = (bubble: Element): boolean => {
      const text = document.createRange();
      text.selectNodeContents(bubble);
      return text.getBoundingClientRect().width <= bubble.getBoundingClientRect().width;
    };
    const chat = document.querySelector('.jp-chat')!;
    const scroller = document.querySelector('.editor-scroll')!;
    return {
      chat: within(chat, document.querySelector('.page-body')!),
      bubbles: [...chat.querySelectorAll('.jp-bubble')].every((b) => within(b, chat) && wraps(b)),
      noSideScroll: scroller.scrollWidth <= scroller.clientWidth,
    };
  });
  expect(fits).toEqual({ chat: true, bubbles: true, noSideScroll: true });
});
