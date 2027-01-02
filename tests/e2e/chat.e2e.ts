/**
 * 聊天记录在真实应用里：插入面板，写起来（回车、Tab、输入法），气泡画在哪一边，点气泡旁边的空白，菜单和右键菜单，
 * 标在消息上面的日期和时间，复制粘贴，保存再打开、崩溃恢复、历史版本的预览，只读，窄窗口和放大。
 * 规则本身（回车、退格、各种粘贴、菜单上的每一项）见 tests/renderer/chat.test.ts；所有物体共同的规则见 figures.e2e.ts。
 */

import { expect, test, type Locator } from '@playwright/test';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { clickMenu, createFile, doc, launch, openFile, save, sendCommand, writeArticle, type Running } from './helpers';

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
const HOME = process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home';

const message = (run: Running, index: number): Locator => doc(run).locator('[data-jp-chat-message]').nth(index);
const nameOf = (run: Running): Locator => doc(run).locator('[data-jp-chat-name]').first();
/** 标着的日期和时间；改它时换成的两个框（日期、时间）。 */
const labels = (run: Running): Locator => doc(run).locator('.jp-chat-time > span');
const dateBox = (run: Running): Locator => run.page.getByTestId('chat-date');
const timeBox = (run: Running): Locator => run.page.getByTestId('chat-time');
const calendar = (run: Running): Locator => run.page.getByTestId('date-picker');

/**
 * 正文最外层的大样：“p:文字”；一段聊天记录写成“名字: <对方说的 >我说的 #题注”，标着日期和时间的，前面多一个“[2026年12月5日 18:30]”。
 */
function blocks(run: Running): Promise<string[]> {
  return doc(run).evaluate((el) =>
    [...el.children]
      .filter((child) => !child.classList.contains('ProseMirror-gapcursor'))
      .map((child) => {
        if (child.tagName !== 'FIGURE') return `p:${child.textContent}`;
        const messages = [...child.querySelectorAll('[data-jp-chat-message]')].map((m) => {
          const above = m.previousElementSibling!;
          return (above.matches('.jp-chat-time') ? `[${above.textContent}]` : '') + (m.getAttribute('data-side') === 'me' ? '>' : '<') + m.textContent;
        });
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

/** 给第 index 条消息标上日期和时间（clock 是一个个敲的数字，比如 1830）。 */
async function stamp(run: Running, index: number, day: string, clock: string): Promise<void> {
  await message(run, index).locator('.jp-bubble').click();
  await sendCommand(run, 'chat:editTime');
  await dateBox(run).fill(day);
  await run.page.keyboard.press('Enter'); // 时间还空着：接着写时间
  await expect(timeBox(run)).toBeFocused();
  await run.page.keyboard.type(clock);
  await run.page.keyboard.press('Enter');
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

test('输入法正在组字时粘贴几行：消息、题注里原有的字一个不少，几行都进来、在里面换行，名字里连成一行；撤销回得去，存好重新打开一样', async () => {
  const { page } = r;
  await writeArticle(r, '组字', '上文');
  await insertChat(r, '小林', '<明天', '>再会');
  await doc(r).locator('figcaption').click();
  await page.keyboard.insertText('题注');
  const before = ['p:上文', '小林: <明天 >再会 #题注', 'p:'];
  await expect.poll(() => blocks(r)).toEqual(before);
  const cdp = await page.context().newCDPSession(page);
  /** 光标放在这一块的第 offset 个字后面，打着拼音时粘贴三行，再选好词。返回这一块里的字，一行行的。 */
  const composePaste = async (block: Locator, offset: number): Promise<string> => {
    await block.evaluate((el, at) => {
      type Root = HTMLElement & { editor: { view: { posAtDOM(node: Node, offset: number): number }; commands: { setTextSelection(pos: number): void } } };
      const { editor } = el.closest('.ProseMirror') as Root;
      editor.commands.setTextSelection(editor.view.posAtDOM(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!, at));
    }, offset);
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    await paste(r, { html: '', text: '一\n二\n三' });
    await cdp.send('Input.imeSetComposition', { text: 'ni hao', selectionStart: 6, selectionEnd: 6 });
    await cdp.send('Input.insertText', { text: '你好' });
    return block.innerText();
  };
  // 几行粘进来，组字就断了，拼音留在原处（OPEN_ISSUES 第 27 条）；要紧的是“天”还在，三行都在
  expect(await composePaste(message(r, 0), 1)).toBe('明ni一\n二\n三你好天');
  expect(await composePaste(doc(r).locator('figcaption'), 2)).toBe('题注ni一\n二\n三你好'); // 在末尾
  expect(await composePaste(nameOf(r), 1)).toBe('小你好一 二 三林'); // 只有一行，组字不断
  const after = ['p:上文', '小你好一 二 三林: <明ni一二三你好天 >再会 #题注ni一二三你好', 'p:'];
  await expect.poll(() => blocks(r)).toEqual(after);

  for (let i = 0; i < 3; i++) await sendCommand(r, 'undo');
  await expect.poll(() => blocks(r)).toEqual(before);
  for (let i = 0; i < 3; i++) await sendCommand(r, 'redo');
  await expect.poll(() => blocks(r)).toEqual(after);
  await save(r);
  await sendCommand(r, 'closeFile');
  await openFile(r);
  await page.getByTestId('article-row').first().click();
  await expect.poll(() => blocks(r)).toEqual(after);
  await expect.poll(() => message(r, 0).innerText()).toBe('明ni一\n二\n三你好天');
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

test('日期和时间：从菜单里标，日期先填好，写几点就行；居中写在那条消息上面，点它在原处改，下面的不动；存好重新打开一样，跟着界面语言写', async () => {
  const { page } = r;
  await writeArticle(r, '约饭', '开头');
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-12-05T22:00'); // 补写的：文章那天不是今天
  await page.keyboard.press('Escape');
  await caretAtEnd(r, doc(r).locator('p').first());
  await insertChat(r, '小林', '<到了吗', '>还有两站', '<好');
  await caretAtEnd(r, message(r, 1).locator('.jp-bubble'));
  await page.getByTestId('tb-chat').click();
  await page.getByTestId('chat-editTime').click();
  await expect(timeBox(r)).toBeFocused();
  await expect(dateBox(r)).toHaveValue('2026-12-05');
  await expect(timeBox(r)).toHaveValue('');
  await page.keyboard.type('1830');
  await page.keyboard.press('Enter');
  await page.keyboard.type('路上'); // 焦点回到那条消息里，接着写
  await expect.poll(() => blocks(r)).toEqual(['p:开头', '小林: <到了吗 [2026年12月5日 18:30]>还有两站路上 <好', 'p:']);

  const box = async (at: Locator) => (await at.boundingBox())!;
  const [panel, label, above, below] = [await box(doc(r).locator('.jp-chat-panel')), await box(labels(r)), await box(message(r, 0)), await box(message(r, 1))];
  expect(label.x + label.width / 2).toBeCloseTo(panel.x + panel.width / 2, 0);
  expect(label.y).toBeGreaterThanOrEqual(above.y + above.height);
  expect(label.y + label.height).toBeLessThanOrEqual(below.y);

  await labels(r).click();
  await expect(timeBox(r)).toHaveValue('18:30');
  expect((await box(message(r, 1))).y).toBeCloseTo(below.y, 0);
  // 点日期框右端的图标，在日历里选前一天：输入框不会因此收起。回车先收起日历，再收起输入框
  await page.getByTestId('chat-date-open').click();
  await page.keyboard.press('ArrowLeft');
  await expect(dateBox(r)).toHaveValue('2026-12-04');
  await page.keyboard.press('Enter');
  await expect(calendar(r)).toHaveCount(0);
  await expect(dateBox(r)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dateBox(r)).toHaveCount(0);
  await expect(labels(r)).toHaveText('2026年12月4日 18:30');

  // 右键菜单里也有。日期跟前面标过的同一天
  await message(r, 2).locator('.jp-bubble').click({ button: 'right' });
  const item = (await r.menus()).at(-1)!.find((i) => i.label === '标上日期和时间…')!;
  expect(item.enabled).toBe(true);
  await sendCommand(r, item.command!);
  await expect(dateBox(r)).toHaveValue('2026-12-04');
  await page.keyboard.type('1905');
  await page.keyboard.press('Escape'); // 和回车一样，也是改完了
  await expect(labels(r)).toHaveText(['2026年12月4日 18:30', '2026年12月4日 19:05']);
  await sendCommand(r, 'undo');
  await expect(labels(r)).toHaveCount(1);
  await sendCommand(r, 'redo');
  await expect(labels(r)).toHaveCount(2);

  await save(r);
  await sendCommand(r, 'closeFile');
  await openFile(r);
  await page.getByTestId('article-row').first().click();
  await expect.poll(() => blocks(r)).toEqual(['p:开头', '小林: <到了吗 [2026年12月4日 18:30]>还有两站路上 [2026年12月4日 19:05]<好', 'p:']);
  await labels(r).first().click();
  await page.getByTestId('chat-time-remove').click();
  await expect(doc(r)).toBeFocused();
  await expect(labels(r)).toHaveText(['2026年12月4日 19:05']);
  await clickMenu(r, '视图', '语言（Language）', 'English');
  await expect(labels(r)).toHaveText(['Dec 4, 2026 19:05']);
});

test('填日期和时间时去了别处：什么都没填就什么都不留，按着鼠标的时候不收起；切到别的软件再回来接着填；填着就保存、就换一篇，都算数', async () => {
  const { page } = r;
  await writeArticle(r, '离开', '');
  await insertChat(r, '小林', '<到了吗', '>还有两站');
  await doc(r).locator('p').last().click();
  await page.keyboard.type('第一行');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二行');
  const open = async (): Promise<void> => {
    await message(r, 0).locator('.jp-bubble').click();
    await sendCommand(r, 'chat:editTime');
    await expect(timeBox(r)).toBeFocused();
  };

  await open();
  const line = (await doc(r).locator('p').last().boundingBox())!;
  await page.mouse.move(line.x + 100, line.y + line.height / 2);
  await page.mouse.down();
  await expect(doc(r)).toBeFocused();
  await expect(timeBox(r)).toBeVisible();
  await page.mouse.up();
  await expect(timeBox(r)).toHaveCount(0);
  await page.keyboard.type('。');
  await expect.poll(() => blocks(r)).toEqual(['小林: <到了吗 >还有两站', 'p:第一行', 'p:第二行。']);

  await open();
  // 窗口失去焦点时浏览器就是这样：发一个 focusout，可焦点还记在这个框上
  await timeBox(r).evaluate((el) => el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  await dateBox(r).fill('2026-12-05');
  await timeBox(r).fill('18:30');
  await save(r);
  await expect(timeBox(r)).toBeVisible();
  await sendCommand(r, 'newArticle');
  await expect(page.getByTestId('title-input')).toHaveValue('');
  await page.getByTestId('article-row').filter({ hasText: '离开' }).click();
  await expect.poll(() => blocks(r)).toEqual(['小林: [2026年12月5日 18:30]<到了吗 >还有两站', 'p:第一行', 'p:第二行。']);
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);

  // 一路按 Tab 走出去，也回到正文
  await labels(r).click();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab'); // 几点、几分、叉
  await expect(doc(r)).toBeFocused();
  await expect(timeBox(r)).toHaveCount(0);
});

test('方向键、选字越过标着的时间；复制出去，它在那条消息上面一行，粘贴回来还标着', async () => {
  const { page } = r;
  await writeArticle(r, '复制', '开头');
  await insertChat(r, '小林', '<到了吗', '>还有两站');
  await stamp(r, 1, '2026-12-05', '1830');
  await caretAtEnd(r, message(r, 0).locator('.jp-bubble'));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('嗯，');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press(END);
  await page.keyboard.type('？');
  await expect.poll(() => blocks(r)).toEqual(['p:开头', '小林: <到了吗？ [2026年12月5日 18:30]>嗯，还有两站', 'p:']);
  await page.keyboard.press(HOME);
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press(`Shift+${END}`);
  await expect.poll(async () => (await copy(r)).text).toBe('小林：到了吗？\n2026年12月5日 18:30\n我：嗯，还有两站');
  const lines = await copy(r);
  await caretAtEnd(r, doc(r).locator('p').first());
  await paste(r, lines);
  await expect.poll(() => blocks(r).then((b) => b[1])).toBe(': <到了吗？ [2026年12月5日 18:30]>嗯，还有两站');
});

test('复制粘贴：剪贴板里的文字写明是谁说的；几条消息粘贴到正文里是一段新的聊天记录，粘贴回来还是一条一条的；整段粘贴在消息里，放到它后面', async () => {
  const { page } = r;
  await writeArticle(r, '复制', '开头');
  await insertChat(r, '小林', '<到了吗', '>还有两站');
  const one = '小林: <到了吗 >还有两站';
  // 从第一条开头选到第二条末尾
  await message(r, 0).locator('.jp-bubble').click();
  await page.keyboard.press(HOME);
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

/** 正文编辑器里用得到的那几样（TipTap 把编辑器挂在正文的元素上）。 */
type Root = HTMLElement & {
  editor: {
    view: { state: { selection: { content(): unknown } }; dragging: unknown; posAtDOM(node: Node, offset: number): number };
    commands: { setTextSelection(range: number | { from: number; to: number }): void; setNodeSelection(pos: number): void };
  };
};

/** 选中从 from 的第 start 个字符，到 to 的第 end 个字符。 */
async function selectAcross(from: Locator, start: number, to: Locator, end: number): Promise<void> {
  const last = await to.elementHandle();
  await from.evaluate(
    (first, { last, start, end }) => {
      const { editor } = first.closest('.ProseMirror') as Root;
      const at = (el: Element, offset: number): number => editor.view.posAtDOM(document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!, offset);
      editor.commands.setTextSelection({ from: at(first, start), to: at(last!, end) });
    },
    { last, start, end },
  );
}

test('往聊天记录旁边的空白里拖放：放到它下面，不把它拆成两段；从名字选到消息，拖进另一条消息：那里放不下名字，就不挪', async () => {
  await writeArticle(r, '拖放', '前面');
  await insertChat(r, '小林', '<到了吗', '>到了');
  const before = ['p:前面', '小林: <到了吗 >到了', 'p:'];
  await expect.poll(() => blocks(r)).toEqual(before);
  /** 在 (x, y) 松开鼠标，放下别处拖来的字；'chat' 是按住边线拖起来的整段聊天记录，选中的还是别处；没有给的，是正文里现在选中的。 */
  const drop = (x: number, y: number, what?: string): Promise<void> =>
    doc(r).evaluate(
      (el, { x, y, what }) => {
        const { view, commands } = (el as Root).editor;
        const data = new DataTransfer();
        if (what === 'chat') {
          commands.setNodeSelection(view.posAtDOM(el.querySelector('figure')!, 0) - 1);
          const node = view.state.selection;
          commands.setTextSelection(1);
          view.dragging = { slice: node.content(), move: true, node };
        } else if (what) data.setData('text/plain', what);
        else view.dragging = { slice: view.state.selection.content(), move: true };
        el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      },
      { x, y, what },
    );
  const chat = (await doc(r).locator('.jp-chat').boundingBox())!;
  for (const x of [chat.x - 20, chat.x + chat.width + 20]) {
    await drop(x, chat.y + chat.height / 2, '拖来的');
    await expect.poll(() => blocks(r)).toEqual(['p:前面', '小林: <到了吗 >到了', 'p:拖来的', 'p:']);
    await sendCommand(r, 'undo');
    await expect.poll(() => blocks(r)).toEqual(before);
    await drop(x, chat.y + chat.height / 2, 'chat'); // 放回它自己旁边：没有挪，也不会多一份
    expect(await blocks(r)).toEqual(before);
  }

  await selectAcross(nameOf(r), 1, message(r, 0), 2);
  const to = (await message(r, 1).locator('.jp-bubble').boundingBox())!;
  await drop(to.x + to.width - 4, to.y + to.height / 2);
  expect(await blocks(r)).toEqual(before);
});

test('选中的从一条消息伸进题注：表情面板放进来的字、⌃K，和按字母键、退格一样，不会把聊天记录拆成两段', async () => {
  const { page } = r;
  await writeArticle(r, '替换', '前面');
  await insertChat(r, '小林', '<到了吗', '>到了');
  await doc(r).locator('figcaption').click();
  await page.keyboard.type('题注');
  const before = ['p:前面', '小林: <到了吗 >到了 #题注', 'p:'];
  await expect.poll(() => blocks(r)).toEqual(before);
  await page.waitForTimeout(600); // 下面的和刚打的字分成两步撤销
  for (const [put, want] of [
    [() => page.keyboard.insertText('😀'), '小林: <到了吗 >到😀注'],
    [() => page.keyboard.press('Control+k'), '小林: <到了吗 >到注'],
  ] as const) {
    await selectAcross(message(r, 1), 1, doc(r).locator('figcaption'), 1);
    await put();
    await expect.poll(() => blocks(r)).toEqual(['p:前面', want, 'p:']);
    await sendCommand(r, 'undo');
    await expect.poll(() => blocks(r)).toEqual(before);
  }
  // 光标停在一条的末尾：下一条是另一个人说的，⌃K 不会把它并上来
  await message(r, 0).click();
  await page.keyboard.press(END);
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(100);
  expect(await blocks(r)).toEqual(before);
});

test('磁盘上没有明文；没保存就被强行杀掉，重新打开时恢复；历史版本里照样画成气泡；回收站里改不了', async () => {
  await writeArticle(r, '崩溃之前', '上面');
  await save(r);
  await insertChat(r, '小林', '<独一无二的一句话', '>');
  await stamp(r, 0, '2026-12-05', '1830');
  const marked = Date.now();
  const recovery = join(r.userData, 'recovery');
  // 只有一份恢复日志，里面有刚标上的时间：它 350 毫秒后交给主进程，再过 800 毫秒写进日志，前面的改动攒久了会早一点写。
  // 早晚说不准，所以等日志安静下来：两秒没有再写，就是都写进去了
  await expect
    .poll(async () => {
      const journals = (await readdir(recovery).catch(() => [] as string[])).filter((n) => n.endsWith('.jpj'));
      return Promise.all(journals.map(async (n) => Date.now() - Math.max(marked, (await stat(join(recovery, n))).mtimeMs) > 2000));
    })
    .toEqual([true]);
  const secret = Buffer.from('独一无二的一句话');
  for (const name of await readdir(recovery)) expect((await readFile(join(recovery, name))).includes(secret)).toBe(false);
  await r.kill();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await r2.page.getByTestId('recovery-apply').click();
  await r2.page.getByTestId('article-row').first().click();
  const want = ['p:上面', '小林: [2026年12月5日 18:30]<独一无二的一句话 >', 'p:'];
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
  await expect(history.locator('.jp-chat-time')).toHaveText('2026年12月5日 18:30');
  await r2.page.keyboard.press('Escape');

  // 回收站里：回车、Tab、打字都不起作用，标着的时间点了也不变成输入框；空着的消息里没有提示，右键菜单里没有它的操作
  const before = await blocks(r2);
  await sendCommand(r2, 'trashArticle');
  await r2.page.getByTestId('nav-trash').click();
  await r2.page.getByTestId('article-row').first().click();
  await expect(r2.page.getByTestId('trash-banner')).toBeVisible();
  await message(r2, 0).locator('.jp-bubble').click();
  for (const key of ['Enter', 'Tab', 'Backspace', 'x']) await r2.page.keyboard.press(key);
  await labels(r2).click();
  expect(await blocks(r2)).toEqual(before);
  expect(await message(r2, 1).locator('.jp-bubble').evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none');
  await message(r2, 0).locator('.jp-bubble').click({ button: 'right' });
  expect((await r2.menus()).at(-1)!.some((i) => i.command?.startsWith('chat:'))).toBe(false);
  await expect(r2.page.getByTestId('tb-chat')).toBeDisabled();
});

test('窄窗口、放大到 300%：聊天记录不超出正文那一栏，气泡、标着的时间、改它的输入框都不超出聊天记录，页面不用横着滚', async () => {
  const { page } = r;
  await writeArticle(r, '宽的', '');
  await insertChat(r, '小林', `<${'很长很长的一句话'.repeat(12)}`, `>${'abcdefghij'.repeat(12)}`);
  await stamp(r, 0, '2026-12-05', '1830');
  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 700));
  for (let i = 0; i < 9; i++) await page.getByTestId('zoom-in').click();
  await expect(page.getByTestId('zoom-value')).toHaveText('300%');
  const fits = () =>
    page.evaluate(() => {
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
        time: [...chat.querySelectorAll('.jp-chat-time > *')].every((el) => within(el, chat)),
        noSideScroll: scroller.scrollWidth <= scroller.clientWidth,
      };
    });
  const all = { chat: true, bubbles: true, time: true, noSideScroll: true };
  expect(await fits()).toEqual(all);
  await labels(r).click();
  await expect(timeBox(r)).toBeVisible();
  expect(await fits()).toEqual(all);
});
