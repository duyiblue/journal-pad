/**
 * 链接：在真实的应用里走一遍——右键插入，按住 ⌘ 点开，紧挨着它用输入法打字，右键菜单里的几样，剪贴板，存盘再打开，
 * 只读的文章和历史版本，英文界面。
 * 规则本身的各种情形见 tests/renderer/link.test.ts；什么样的算网址见 tests/unit/link.test.ts。
 * 测试模式下不真的打开浏览器，只记下要打开的是哪个网址（opened）。
 */

import { expect, test, type CDPSession } from '@playwright/test';
import { clickMenu, clickOn, createFile, doc, DOC_END, dragOver, launch, MOD, openFile, save, sendCommand, spot, writeArticle, type Running } from './helpers';

let r: Running;
let r2: Running | undefined;
test.afterEach(async () => {
  await r2?.cleanup();
  r2 = undefined;
  await r?.cleanup();
});

const DOC_START = process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home';
const links = (run: Running) => doc(run).locator('.jp-link');
const paras = (run: Running) => doc(run).locator('p');
/** 最近一次弹出的右键菜单上，跟链接有关的那几项。 */
const linkItems = async (run: Running) =>
  (await run.menus())
    .at(-1)!
    .filter((i) => i.command?.endsWith('Link'))
    .map((i) => i.label);

/** 相当于在右键菜单里选了“插入链接…”：填好，按回车。 */
async function insertLink(run: Running, url: string, name?: string): Promise<void> {
  const { page } = run;
  await sendCommand(run, 'insertLink');
  await expect(page.getByTestId('link-url')).toBeFocused();
  await page.keyboard.insertText(url);
  if (name !== undefined) await page.getByTestId('link-name').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('dlg-link')).toHaveCount(0);
  await expect(doc(run)).toBeFocused();
}

/** 用输入法打 text：先是一段段拼音，再上屏。 */
async function compose(cdp: CDPSession, text: string, ...pinyin: string[]): Promise<void> {
  for (const p of pinyin) await cdp.send('Input.imeSetComposition', { text: p, selectionStart: p.length, selectionEnd: p.length });
  await cdp.send('Input.insertText', { text });
}

/** 按住 ⌘ 点第 n 处链接。 */
async function follow(run: Running, n = 0): Promise<void> {
  await links(run).nth(n).click({ modifiers: [MOD] });
}

test('右键插入：填网址，按回车，接着写的是普通的字；光点一下是放光标，按住 ⌘ 点才打开；停在上面写着网址；撤销一步就没有了；存盘再打开还在', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '读报', '今天看到');
  await doc(r).locator('p').first().click({ button: 'right' });
  expect(await linkItems(r)).toEqual(['插入链接…']);
  await page.keyboard.press(DOC_END);
  await sendCommand(r, 'insertLink'); // 相当于点了那一项
  const dialog = page.getByTestId('dlg-link');
  await expect(dialog).toContainText('插入链接');
  await expect(page.getByTestId('link-url')).toBeFocused();
  await expect(page.getByTestId('link-ok')).toBeDisabled();
  await page.keyboard.insertText('https://example.com/a?b=1');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await page.keyboard.type(', and so on');
  await expect(links(r)).toHaveText(['https://example.com/a?b=1']);
  await expect(paras(r)).toHaveText(['今天看到https://example.com/a?b=1, and so on']);

  await links(r).click({ position: { x: 30, y: 6 } });
  await page.waitForTimeout(600); // 编辑器把半秒之内的两下当成双击
  expect(await r.opened()).toEqual([]);
  await expect(links(r)).toHaveAttribute('title', /https:\/\/example\.com\/a\?b=1\n.*点击打开/);
  const cursor = () => links(r).evaluate((el) => getComputedStyle(el).cursor);
  expect(await cursor()).toBe('text');
  await page.keyboard.down(MOD);
  expect(await cursor()).toBe('pointer');
  await page.keyboard.up(MOD);
  expect(await cursor()).toBe('text');
  await follow(r);
  expect(await r.opened()).toEqual(['https://example.com/a?b=1']);
  await links(r).dblclick({ modifiers: [MOD] }); // 习惯双击的人：也只打开一次
  expect((await r.opened()).length).toBe(2);

  await save(r);
  await page.keyboard.press(`${MOD}+z`);
  await expect(paras(r)).toHaveText(['今天看到https://example.com/a?b=1']);
  await page.keyboard.press(`${MOD}+z`);
  await expect(links(r)).toHaveCount(0);
  await expect(paras(r)).toHaveText(['今天看到']);
  await r.queueAnswer(1); // 不保存
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(links(r2)).toHaveText(['https://example.com/a?b=1']);
  await follow(r2);
  expect(await r2.opened()).toEqual(['https://example.com/a?b=1']);
});

test('紧挨着链接用输入法打字：刚插完就打、在它前面打，都不在里面；中间打的、换掉中间几个字的在里面；从它前面选到里面、选中整个名字再打，字都不多不少', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '输入法', '');
  const cdp = await page.context().newCDPSession(page);
  /** 用鼠标选中（picked），或者点在一段字中间（at），再用输入法打字；之后正文是 want，其中是链接的是 link。 */
  const type = async (where: { picked: string } | { at: string }, word: string, pinyin: string[], want: string, link: string[]): Promise<void> => {
    if ('picked' in where) await dragOver(r, where.picked);
    else await clickOn(r, where.at);
    await compose(cdp, word, ...pinyin);
    await expect(paras(r)).toHaveText([want]);
    await expect(links(r)).toHaveText(link);
  };
  await insertLink(r, 'https://example.com', '这片报道');
  await compose(cdp, '写得', 'xie', 'xie de'); // 对话框一收起就打
  await compose(cdp, '好', 'hao');
  await expect(paras(r)).toHaveText(['这片报道写得好']);
  await expect(links(r)).toHaveText(['这片报道']);
  await page.waitForTimeout(300); // 打完字紧接着按 ⌘↑，光标会被拽回去（和链接无关，见 docs/OPEN_ISSUES.md 第 2 节第 31 条）
  await page.keyboard.press(DOC_START); // 它就是这一段的开头
  await compose(cdp, '看', 'k', 'kan');
  await expect(paras(r)).toHaveText(['看这片报道写得好']);
  await expect(links(r)).toHaveText(['这片报道']);

  await type({ picked: '片' }, '篇', ['p', 'pian'], '看这篇报道写得好', ['这篇报道']);
  await type({ at: '报道' }, '新', ['x', 'xin'], '看这篇报新道写得好', ['这篇报新道']);
  await type({ picked: '看这' }, '那', ['n', 'na'], '那篇报新道写得好', ['篇报新道']);
  await type({ picked: '新道' }, '告', ['g', 'gao'], '那篇报告写得好', ['篇报']); // 换掉末尾的：和在它后面打的一样
  await type({ picked: '篇报' }, '份', ['f', 'fen'], '那份告写得好', []);
  await save(r);
  await expect(paras(r)).toHaveText(['那份告写得好']);
});

test('右键菜单：点在链接上能打开、复制网址、修改、去掉；点在旁边是插入；选中了好几处，可以一起去掉；只读的文章里只能打开、复制', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '右键', '看');
  await insertLink(r, 'https://example.com/old', '这篇');
  await page.keyboard.type(' and ');
  await insertLink(r, 'www.example.com');
  await links(r).first().click({ button: 'right' });
  const all = ['打开链接', '复制网址', '修改链接…', '去掉链接'];
  expect(await linkItems(r)).toEqual(all);
  await sendCommand(r, 'openLink');
  await expect.poll(() => r.opened()).toEqual(['https://example.com/old']);
  await sendCommand(r, 'editLink');
  await expect(page.getByTestId('dlg-link')).toContainText('修改链接');
  await expect(page.getByTestId('link-url')).toHaveValue('https://example.com/old');
  await expect(page.getByTestId('link-name')).toHaveValue('这篇');
  await page.keyboard.insertText('https://example.com/new'); // 原来的网址选中着，直接换掉
  await page.getByTestId('link-ok').click();
  await expect(links(r)).toHaveText(['这篇', 'www.example.com']);
  await follow(r, 0);
  expect((await r.opened()).at(-1)).toBe('https://example.com/new');

  // 复制网址，再粘贴：只是文字
  await links(r).nth(1).click({ button: 'right' });
  await sendCommand(r, 'copyLink');
  await page.keyboard.press(DOC_END);
  await page.keyboard.press('Enter');
  await expect(async () => {
    await page.keyboard.press(`${MOD}+v`);
    await expect(paras(r).last()).toContainText('https://www.example.com', { timeout: 500 });
  }).toPass();
  await expect(links(r)).toHaveCount(2);

  // 点在一行末尾后面的空白处：光标紧挨着链接，说的却不是它
  const box = (await paras(r).first().boundingBox())!;
  await page.mouse.click(box.x + box.width - 5, box.y + box.height / 2, { button: 'right' });
  expect(await linkItems(r)).toEqual(['插入链接…']);
  await page.keyboard.press(`${MOD}+a`);
  await paras(r).last().click({ button: 'right' });
  expect(await linkItems(r)).toEqual(['去掉链接', '插入链接…']);
  await links(r).first().click({ button: 'right' }); // 点着一处的，还可以打开它
  expect(await linkItems(r)).toEqual([...all, '插入链接…']);
  await sendCommand(r, 'removeLink');
  await expect(links(r)).toHaveCount(0);
  await expect(paras(r).first()).toHaveText('看这篇 and www.example.com');
  await page.keyboard.press(`${MOD}+z`);
  await expect(links(r)).toHaveCount(2);

  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await links(r).first().click({ button: 'right' });
  expect(await linkItems(r)).toEqual(all.slice(0, 2));
  await follow(r, 1);
  expect((await r.opened()).at(-1)).toBe('https://www.example.com/');
});

test('剪贴板：链接复制到别的软件里也是链接，粘贴回来还是链接；网页上带着链接的字、粘贴进来的网址，只有字', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '剪贴板', '看');
  await insertLink(r, 'https://example.com/a', '这篇');
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press(`${MOD}+c`);
  const html = await r.app.evaluate(async ({ clipboard }) => (await (await clipboard.read())[0]!.getType('text/html')).text());
  expect(html).toContain('href="https://example.com/a"');
  await page.keyboard.press(DOC_END);
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${MOD}+v`);
  await expect(paras(r)).toHaveText(['看这篇', '看这篇']);
  await expect(links(r)).toHaveText(['这篇', '这篇']);

  await page.keyboard.press('Enter');
  await doc(r).evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/html', '<p><b>网页</b>上的<a href="https://example.com/b">链接</a></p>');
    data.setData('text/plain', '网页上的链接 https://example.com/c');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(paras(r).last()).toHaveText('网页上的链接 https://example.com/c');
  await expect(links(r)).toHaveCount(2);
  await page.getByTestId('paste-rich').click();
  await expect(paras(r).last()).toHaveText('网页上的链接');
  await expect(paras(r).last().locator('strong')).toHaveText('网页');
  await expect(links(r)).toHaveCount(2);
});

test('填的不是网址：对话框不关，写明原因；Esc 收起，什么都不变；历史版本里的链接也能打开；英文界面', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;
  await writeArticle(r, 'Links', 'See ', 'Diary');
  await clickMenu(r, 'Insert', 'Link…');
  await expect(page.getByTestId('dlg-link')).toContainText('Insert Link');
  await page.keyboard.insertText('not a link');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('link-error')).toBeVisible();
  await page.keyboard.insertText('example.com'); // 填错的那些选中着，直接换掉
  await expect(page.getByTestId('link-error')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dlg-link')).toHaveCount(0);
  await expect(doc(r)).toBeFocused();
  await expect(paras(r)).toHaveText(['See ']);

  await insertLink(r, 'example.com', 'this');
  await expect(links(r)).toHaveText(['this']);
  const at = await spot(r, 'this');
  await page.mouse.move(at.mid, at.y);
  await expect(links(r)).toHaveAttribute('title', /^https:\/\/example\.com\n/);
  await save(r);
  await page.keyboard.type(' again');
  await save(r);
  await sendCommand(r, 'showHistory');
  const preview = page.locator('.history-doc .jp-link');
  await page.locator('.history-item[data-kind="version"]').click();
  await expect(preview).toHaveText('this');
  await preview.click({ modifiers: [MOD] });
  await expect.poll(() => r.opened()).toEqual(['https://example.com/']);
});
