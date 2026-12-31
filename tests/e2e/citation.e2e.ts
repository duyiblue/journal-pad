/**
 * 引用：在真实的应用里走一遍——选中一段话“复制为引用”、到另一篇“粘贴引用”、换显示的样子、
 * 用鼠标点引用跳到原文、点“返回”回来，以及存盘再打开、回收站、英文界面、剪贴板。
 * 规则本身的各种情形（时序、只读、撤销、空白草稿……）见 tests/renderer/citation.test.ts。
 */

import { expect, test } from '@playwright/test';
import { clickMenu, clickOn, createFile, doc, dragOver, launch, MOD, openFile, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const row = (run: Running, title: string) => run.page.getByTestId('article-row').filter({ hasText: title });
const cites = (run: Running) => doc(run).locator('.jp-cite');
const title = (run: Running) => run.page.getByTestId('title-input');

/** 把屏幕上这篇文章的固有时间改成 stamp（'YYYY-MM-DDTHH:mm'）。 */
async function setDate(run: Running, stamp: string): Promise<void> {
  const { page } = run;
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill(stamp);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inherent-menu')).toHaveCount(0);
}

let clicked = 0;
/**
 * 用鼠标点正文里的第 n 处引用。
 * 编辑器把半秒之内、落在同一处的两下点击当成双击（那是选词的手势，不跳转）：测试点得比人快得多，
 * 所以每次落点错开一点，免得隔着好几步操作的两次点击被算成一次双击。
 */
async function clickCite(run: Running, n = 0): Promise<void> {
  const target = cites(run).nth(n);
  const box = (await target.boundingBox())!;
  await target.click({ position: { x: Math.min(6 + (clicked++ % 3) * 14, box.width - 4), y: box.height / 2 } });
}

/** 引用菜单里的一项（先把菜单打开）。 */
async function citeMenu(run: Running, item: string): Promise<void> {
  const { page } = run;
  if ((await page.getByTestId('cite-menu').count()) === 0) await page.getByTestId('tb-cite').click();
  await page.getByTestId(item).click();
}

/** 新建“周末去了海边”（2026 年 12 月 5 日），把它整篇复制为引用；再新建“读后感”，在“想起那天”后面粘贴。 */
async function citedPair(run: Running): Promise<void> {
  const { page } = run;
  await writeArticle(run, '周末去了海边', '浪很大，风也很大。');
  await setDate(run, '2026-12-05T18:40');
  await citeMenu(run, 'cite-copy');
  await writeArticle(run, '读后感', '想起那天');
  await setDate(run, '2026-12-08T21:00');
  await doc(run).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await citeMenu(run, 'cite-paste');
  await expect(cites(run)).toHaveText(['（2026年12月5日）']);
}

test('选中一段话“复制为引用”，到另一篇“粘贴引用”；点一下引用跳到原文，那段话标出来并滚到眼前；点“返回”回到刚才写的地方', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;

  // 窗口是默认大小时，工具栏（连同最右边的批注按钮）排成一行，没有被挤到第二行去
  const bar = await page.evaluate(() => {
    const toolbar = document.querySelector('[data-testid="toolbar"]')!.getBoundingClientRect();
    const last = document.querySelector('[data-testid="tb-annotate"]')!.getBoundingClientRect();
    const undo = document.querySelector('[data-testid="tb-undo"]')!.getBoundingClientRect();
    return { height: toolbar.height, sameRow: Math.abs(last.top - undo.top) < 1, room: toolbar.right - last.right };
  });
  expect(bar.sameRow).toBe(true);
  expect(bar.height).toBeLessThan(48);
  expect(bar.room).toBeGreaterThanOrEqual(8);

  // 被引的文章很长，要引的那句话在很后面：不滚动是看不到的
  await writeArticle(r, '周末去了海边', '');
  for (let i = 1; i <= 45; i++) {
    await page.keyboard.insertText(`第 ${i} 行：路上的事。`);
    await page.keyboard.press('Enter');
  }
  await page.keyboard.insertText('到了才发现浪很大，风也很大，站都站不稳。');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('后来就回去了。');
  await setDate(r, '2026-12-05T18:40');

  // 什么都没选：菜单上说引的是整篇；没复制过，“粘贴引用”点不了
  await doc(r).click();
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-copy')).toContainText('复制为引用：这篇文章');
  await expect(page.getByTestId('cite-paste')).toBeDisabled();
  await expect(page.getByTestId('cite-style-title')).toHaveText('新插入的引用显示为');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cite-menu')).toHaveCount(0);

  // 用鼠标选中那句话里的一段，“复制为引用”
  await doc(r).locator('p', { hasText: '浪很大' }).scrollIntoViewIfNeeded();
  await dragOver(r, '浪很大，风也很大');
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-copy')).toContainText('复制为引用：选中的这段话');
  await page.getByTestId('cite-copy').click();
  await expect(page.getByTestId('cite-menu')).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('已复制引用：《周末去了海边》里选中的这段话');
  await expect(doc(r)).toBeFocused(); // 点工具栏不抢走正文的焦点和选区

  // 到另一篇里粘贴
  await writeArticle(r, '读后感', '想起那天');
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-held')).toHaveText('已复制：《周末去了海边》里的“浪很大，风也很大”');
  await page.getByTestId('cite-paste').click();
  await expect(cites(r)).toHaveText(['（2026年12月5日）']);
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('的事。');
  await expect(doc(r).locator('p')).toHaveText(['想起那天（2026年12月5日）的事。']);
  // 引用显示的字不是这篇文章自己的：不计字数，列表的摘要里只留一个空当
  await expect(page.getByTestId('word-count')).toHaveText('7 字');
  await expect(row(r, '读后感').locator('.row-excerpt')).toHaveText('想起那天 的事。');
  await expect(cites(r)).toHaveAttribute('title', /周末去了海边 · 2026年12月5日\n“浪很大，风也很大”\n点击前往原文/);
  // 光标挨着这处引用时，工具栏上的引号亮着
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('tb-cite')).toHaveClass(/on/);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tb-cite')).not.toHaveClass(/on/);
  await expect(page.getByTestId('cite-trail')).toHaveCount(0);

  // 点一下引用：到了被引的文章，那段话标着，而且看得见
  await clickCite(r);
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(row(r, '周末去了海边')).toHaveClass(/active/);
  const marked = doc(r).locator('.jp-cited');
  await expect(marked).toHaveText('浪很大，风也很大');
  await expect(marked).toBeInViewport({ ratio: 1 });
  // 滚动的只是正文那一栏，整个页面没有被带着挪动
  const scrolled = await page.evaluate(() => ({
    area: document.querySelector('[data-testid="editor-scroll"]')!.scrollTop,
    others: ['html', 'body', '.app-main', '.workspace', '[data-testid="editor-pane"]', '.editor-area'].map((sel) => document.querySelector(sel)!.scrollTop),
  }));
  expect(scrolled.area).toBeGreaterThan(200);
  expect(scrolled.others).toEqual([0, 0, 0, 0, 0, 0]);
  // 被引的文章没有因此变成“有改动”（跳转之前那两篇都还没保存，所以这里比的是：再保存一次之后跳一趟，状态不变）
  await save(r);

  // 编辑区上方出现“返回”
  const back = page.getByTestId('cite-back');
  await expect(back).toHaveText('返回《读后感》');
  await back.click();
  await expect(title(r)).toHaveValue('读后感');
  await expect(page.getByTestId('cite-trail')).toHaveCount(0);
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('！'); // 光标回到了那处引用后面
  await expect(doc(r).locator('p')).toHaveText(['想起那天（2026年12月5日）！的事。']);

  // 再跳一趟：只是去看一眼，两篇文章都不算有改动
  await save(r);
  await clickCite(r);
  await expect(marked).toHaveText('浪很大，风也很大');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  // 用键盘返回
  await page.keyboard.press(`${MOD}+[`);
  await expect(title(r)).toHaveValue('读后感');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  // 回去再看那篇：上次标着的那段话不再标着
  await row(r, '周末去了海边').click();
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(marked).toHaveCount(0);

  // 纸面放大到两倍：照样滚到那段话，页面不会被带着横向挪动
  // （另起一段再粘贴一处：放大之后原来那一行会折行，折成两截的引用不好让测试去点；单独一行的不会折）
  await row(r, '读后感').click();
  await expect(title(r)).toHaveValue('读后感');
  await doc(r).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${MOD}+k`);
  await expect(cites(r)).toHaveCount(2);
  for (const next of ['110%', '125%', '150%', '175%', '200%']) {
    await page.getByTestId('zoom-in').click();
    await expect(page.getByTestId('zoom-value')).toHaveText(next);
  }
  await clickCite(r, 1);
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(marked).toHaveText('浪很大，风也很大');
  await expect(marked).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.querySelector('[data-testid="editor-scroll"]')!.scrollLeft)).toBe(0);
  expect(await page.evaluate(() => document.querySelector('[data-testid="editor-pane"]')!.scrollTop)).toBe(0);
});

test('引用像正文里的一个字：只有它的文章不是空的；紧挨着它用输入法打字不出错；方向键一步越过，退格一下删掉，撤销回来', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '周末去了海边', '浪很大，风也很大。');
  await setDate(r, '2026-12-05T18:40');
  await citeMenu(r, 'cite-copy');

  // 新建的文章里只放一处引用：它是内容，“在这里开始写”的提示不再显示；离开再回来，这篇文章还在
  await writeArticle(r, '', '');
  await expect(doc(r).locator('p.is-editor-empty')).toHaveCount(1);
  await page.keyboard.press(`${MOD}+k`);
  await expect(cites(r)).toHaveText(['（2026年12月5日）']);
  await expect(doc(r).locator('p.is-editor-empty')).toHaveCount(0);
  await expect(page.getByTestId('word-count')).toHaveText('0 字');
  await row(r, '周末去了海边').click();
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await page.getByTestId('article-row').filter({ hasText: '无标题' }).click();
  await expect(cites(r)).toHaveText(['（2026年12月5日）']);

  // 紧跟在引用后面（段落的末尾）、紧挨在它前面（段落的开头）用输入法打字
  await doc(r).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'na', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.imeSetComposition', { text: 'na tian', selectionStart: 7, selectionEnd: 7 });
  await cdp.send('Input.insertText', { text: '那天' });
  await expect(doc(r).locator('p')).toHaveText(['（2026年12月5日）那天']);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  await cdp.send('Input.imeSetComposition', { text: 'xiang', selectionStart: 5, selectionEnd: 5 });
  await cdp.send('Input.imeSetComposition', { text: 'xiang qi', selectionStart: 8, selectionEnd: 8 });
  await cdp.send('Input.insertText', { text: '想起' });
  await expect(doc(r).locator('p')).toHaveText(['想起（2026年12月5日）那天']);
  await expect(cites(r)).toHaveCount(1);
  await page.keyboard.type('了');
  await expect(doc(r).locator('p')).toHaveText(['想起了（2026年12月5日）那天']);
  await page.waitForTimeout(600); // 下面的删除和上面打的字分成两步撤销

  // 方向键一步越过它；退格一下把它整个删掉；撤销回来
  await expect(page.getByTestId('tb-cite')).toHaveClass(/on/); // 光标紧挨在它前面
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tb-cite')).toHaveClass(/on/); // 越过去了：紧挨在它后面
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('tb-cite')).not.toHaveClass(/on/);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Backspace');
  await expect(cites(r)).toHaveCount(0);
  await expect(doc(r).locator('p')).toHaveText(['想起了那天']);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('p')).toHaveText(['想起了（2026年12月5日）那天']);
  // 按着 Shift 选中它，打字替换掉
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByTestId('tb-cite')).toHaveClass(/on/);
  await page.keyboard.type('海边');
  await expect(doc(r).locator('p')).toHaveText(['想起了海边那天']);
  await expect(cites(r)).toHaveCount(0);
});

test('引用显示成日期、标题还是两样都要，放不放进括号：在引号菜单里选；被引的文章改了标题、日期，引用当场跟着变', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await citedPair(r);
  await page.waitForTimeout(600); // 之后的操作和粘贴分成两步撤销

  // 光标紧跟在引用后面：菜单里选的样子用在这处引用上
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-style-title')).toHaveText('这处引用显示为');
  await expect(page.getByTestId('cite-show-date')).toHaveClass(/on/);
  await expect(page.getByTestId('cite-paren')).toHaveClass(/on/);
  // 每种样子旁边写着它实际显示出来的字
  await expect(page.getByTestId('cite-show-date').locator('.cite-example')).toHaveText('（2026年12月5日）');
  await expect(page.getByTestId('cite-show-title').locator('.cite-example')).toHaveText('（《周末去了海边》）');
  await expect(page.getByTestId('cite-show-both').locator('.cite-example')).toHaveText('（《周末去了海边》，2026年12月5日）');

  await page.getByTestId('cite-show-title').click();
  await expect(cites(r)).toHaveText(['（《周末去了海边》）']);
  await expect(page.getByTestId('cite-show-title')).toHaveClass(/on/); // 菜单还开着，可以接着选
  await page.getByTestId('cite-show-both').click();
  await expect(cites(r)).toHaveText(['（《周末去了海边》，2026年12月5日）']);
  await page.getByTestId('cite-paren').click();
  await expect(cites(r)).toHaveText(['《周末去了海边》（2026年12月5日）']);
  await expect(page.getByTestId('cite-paren')).not.toHaveClass(/on/);
  await expect(page.getByTestId('cite-show-title').locator('.cite-example')).toHaveText('《周末去了海边》');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cite-menu')).toHaveCount(0);
  await expect(doc(r)).toBeFocused();

  // 每换一次是一步撤销
  await page.keyboard.press(`${MOD}+z`);
  await expect(cites(r)).toHaveText(['（《周末去了海边》，2026年12月5日）']);
  await page.keyboard.press(`${MOD}+z`);
  await expect(cites(r)).toHaveText(['（《周末去了海边》）']);
  await page.keyboard.press(`${MOD}+Shift+z`);
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(cites(r)).toHaveText(['《周末去了海边》（2026年12月5日）']);

  // 选的样子记住了：新粘贴的引用照这个样子来
  await page.keyboard.type('，又见');
  await page.keyboard.press(`${MOD}+k`);
  await expect(cites(r)).toHaveText(['《周末去了海边》（2026年12月5日）', '《周末去了海边》（2026年12月5日）']);
  // 引用跟着所在文字的格式：选中全文加粗、放大，引用也一样
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press(`${MOD}+b`);
  await expect(doc(r).locator('strong .jp-cite')).toHaveCount(2);
  await page.keyboard.press(`${MOD}+b`);
  await expect(doc(r).locator('strong')).toHaveCount(0);
  // 全选着：两处一起改
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-style-title')).toHaveText('选中的 2 处引用显示为');
  await page.getByTestId('cite-show-title').click();
  await page.keyboard.press('Escape');
  await expect(cites(r)).toHaveText(['《周末去了海边》', '《周末去了海边》']);

  // 被引的文章改了标题、改了日期：回来看，引用已经是新的
  await row(r, '周末去了海边').click();
  await title(r).fill('在海边的两天');
  await setDate(r, '2025-01-31T08:00');
  await row(r, '读后感').click();
  await expect(cites(r)).toHaveText(['《在海边的两天》', '《在海边的两天》']);
  await expect(cites(r).first()).toHaveAttribute('title', /在海边的两天 · 2025年1月31日/);

  // 引用自己这篇：改标题、改日期的时候，屏幕上的引用当场跟着变（不用切走再回来）
  await writeArticle(r, '自己引自己', '见');
  await setDate(r, '2026-12-10T08:00');
  await citeMenu(r, 'cite-copy');
  await doc(r).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.press(`${MOD}+k`);
  await expect(cites(r)).toHaveText(['《自己引自己》']);
  await title(r).fill('换了个标题');
  await expect(cites(r)).toHaveText(['《换了个标题》']);
  await title(r).press('Enter');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await citeMenu(r, 'cite-show-both');
  await page.keyboard.press('Escape');
  await expect(cites(r)).toHaveText(['《换了个标题》（2026年12月10日）']);
  await setDate(r, '2024-02-29T08:00');
  await expect(cites(r)).toHaveText(['《换了个标题》（2024年2月29日）']);
  // 点它：就在这一篇里，“返回”说的是“刚才的位置”
  await clickCite(r);
  await expect(page.getByTestId('cite-back')).toHaveText('返回刚才的位置');
  await page.getByTestId('cite-dismiss').click();
  await expect(page.getByTestId('cite-trail')).toHaveCount(0);
});

test('快捷键和菜单：⇧⌘K 复制为引用、⌘K 粘贴引用、⌘[ 返回；存盘、关掉再打开，引用都在，照样跳得过去', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '周末去了海边', '浪很大，风也很大。');
  await setDate(r, '2026-12-05T18:40');
  await dragOver(r, '风也很大');
  await page.keyboard.press(`${MOD}+Shift+k`);
  await expect(page.locator('.toast')).toContainText('已复制引用：《周末去了海边》里选中的这段话');

  await writeArticle(r, '读后感', '想起');
  await page.keyboard.press(`${MOD}+k`);
  await expect(cites(r)).toHaveText(['（2026年12月5日）']);
  // 菜单里的同样两项
  await clickMenu(r, '编辑', '复制为引用'); // 没有选区：引的是“读后感”整篇
  await expect(page.locator('.toast').last()).toContainText('已复制引用：《读后感》。');
  await row(r, '周末去了海边').click();
  await expect(title(r)).toHaveValue('周末去了海边');
  await doc(r).click();
  await clickMenu(r, '编辑', '粘贴引用');
  await expect(cites(r)).toHaveCount(1);
  await row(r, '读后感').click();
  await expect(title(r)).toHaveValue('读后感');

  await save(r);
  await r.close();
  r = await launch({ dir: r.dir });
  await openFile(r);
  await expect(r.page.getByTestId('workspace')).toBeVisible();
  await row(r, '读后感').click();
  await expect(cites(r)).toHaveText(['（2026年12月5日）']);
  await clickCite(r);
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(doc(r).locator('.jp-cited')).toHaveText('风也很大');
  await clickMenu(r, '文章', '返回引用处');
  await expect(title(r)).toHaveValue('读后感');
  await expect(r.page.getByTestId('save-state')).not.toHaveClass(/dirty/);
});

test('被引的文章在回收站里也跳得过去；永久删除之后引用显示“已不存在”；回收站里的文章里的引用照样可以点', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await citedPair(r);
  await save(r);

  // 把被引的那篇移到回收站：引用照常，点了到回收站里去看它
  await row(r, '周末去了海边').click();
  await expect(title(r)).toHaveValue('周末去了海边');
  await clickMenu(r, '文章', '移到回收站');
  await expect(row(r, '周末去了海边')).toHaveCount(0);
  await row(r, '读后感').click();
  await expect(cites(r)).toHaveText(['（2026年12月5日）']);
  await expect(cites(r)).toHaveAttribute('title', /这篇文章在回收站里/);
  await clickCite(r);
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await expect(page.getByTestId('nav-trash')).toHaveClass(/active/);
  await expect(row(r, '周末去了海边')).toHaveClass(/active/);
  await page.getByTestId('cite-back').click();
  await expect(title(r)).toHaveValue('读后感');
  await expect(page.getByTestId('nav-all')).toHaveClass(/active/);

  // 把引用别人的那篇也移到回收站：只读了，引号菜单里不能粘贴，但里面的引用照样可以点
  await clickMenu(r, '文章', '移到回收站');
  await page.getByTestId('nav-trash').click();
  await row(r, '读后感').click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-paste')).toBeDisabled();
  await expect(page.getByTestId('cite-style-title')).toHaveText('新插入的引用显示为');
  await page.keyboard.press('Escape');
  await clickCite(r);
  await expect(title(r)).toHaveValue('周末去了海边');
  await page.getByTestId('cite-back').click();
  await expect(title(r)).toHaveValue('读后感');
  await page.getByTestId('restore-article').click();
  await expect(page.getByTestId('trash-banner')).toHaveCount(0);

  // 永久删除被引的那篇：引用灰掉，写着“已不存在”；点了只说明一声
  await row(r, '周末去了海边').click();
  await r.queueAnswer(0);
  await page.getByTestId('purge-article').click();
  await expect(row(r, '周末去了海边')).toHaveCount(0);
  await page.getByTestId('nav-all').click();
  await row(r, '读后感').click();
  await expect(cites(r)).toHaveText(['（引用的文章已不存在）']);
  await expect(cites(r)).toHaveClass(/missing/);
  await clickCite(r);
  await expect(page.locator('.toast').last()).toContainText('这处引用指向的文章已经不存在了');
  await expect(title(r)).toHaveValue('读后感');
  await expect(page.getByTestId('cite-trail')).toHaveCount(0);
});

test('连同引用一起复制、粘贴：粘回来还是一处引用，被引的那段原文不进剪贴板；格式刷拿在手里时点引用是刷格式，不是跳走；历史版本的预览里引用只是显示', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await citedPair(r);
  await page.keyboard.type('的事');
  // 后面再引一段话：这一处引用里记着被引的原文
  await row(r, '周末去了海边').click();
  await expect(title(r)).toHaveValue('周末去了海边');
  await dragOver(r, '风也很大');
  await page.keyboard.press(`${MOD}+Shift+k`);
  await row(r, '读后感').click();
  await expect(title(r)).toHaveValue('读后感');
  await doc(r).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.press(`${MOD}+k`);
  await expect(doc(r).locator('p')).toHaveText(['想起那天（2026年12月5日）的事（2026年12月5日）']);
  await save(r);

  // 全选、复制：带着引用的那一截 HTML，以及当时显示的字（粘到别的软件里看到的就是这些字）。
  // 被引的那段原文是另一篇文章里的字，不能藏在剪贴板里跟着带出去：前后文也一样。
  const copyAll = async (): Promise<{ html: string; text: string }> => {
    await page.keyboard.press(`${MOD}+a`);
    return doc(r).evaluate((el) => {
      const data = new DataTransfer();
      el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      return { html: data.getData('text/html'), text: data.getData('text/plain') };
    });
  };
  const copied = await copyAll();
  expect(copied.text).toBe('想起那天（2026年12月5日）的事（2026年12月5日）');
  expect(copied.html.match(/data-ticket=/g)).toHaveLength(1); // 只有引了一段话的那一处带着取回原文用的号码
  expect(copied.html.match(/data-jp-cite=/g)).toHaveLength(2);
  expect(copied.html).toContain('（2026年12月5日）');
  expect(copied.html).not.toContain('风也很大');
  expect(copied.html).not.toContain('浪很大');

  const paste = (clip: { html: string; text: string }): Promise<void> =>
    doc(r).evaluate((el, c) => {
      const data = new DataTransfer();
      data.setData('text/html', c.html);
      data.setData('text/plain', c.text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, clip);
  const marked = doc(r).locator('.jp-cited');

  await writeArticle(r, '另一篇', '');
  await paste(copied);
  await expect(doc(r).locator('p')).toHaveText(['想起那天（2026年12月5日）的事（2026年12月5日）']);
  await expect(cites(r)).toHaveCount(2);
  await clickCite(r);
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(marked).toHaveCount(0); // 头一处引的是整篇
  await page.getByTestId('cite-back').click();
  await expect(title(r)).toHaveValue('另一篇');
  // 在同一个窗口里粘回来的，被引的那段话还在：跳过去照样标出来
  await clickCite(r, 1);
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(marked).toHaveText('风也很大');
  await page.getByTestId('cite-back').click();
  await expect(title(r)).toHaveValue('另一篇');

  // 换了一个窗口、或者软件重新打开过再粘贴（剪贴板里的号码在这里对不上）：还是引用，只是引的是整篇文章
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.press('Enter');
  await paste({ ...copied, html: copied.html.replace(/data-ticket="[^"]*"/g, 'data-ticket="elsewhere-1"') });
  await expect(cites(r)).toHaveCount(4);
  await clickCite(r, 3);
  await expect(title(r)).toHaveValue('周末去了海边');
  await expect(marked).toHaveCount(0);
  await page.getByTestId('cite-back').click();
  await expect(title(r)).toHaveValue('另一篇');

  // 格式刷拿在手里：点引用是把格式刷上去，不跳走
  await clickOn(r, '想起');
  await page.keyboard.press(`${MOD}+b`); // 光标处接下来的字加粗：取下来的就是“加粗”
  await page.getByTestId('tb-painter').click();
  await expect(page.getByTestId('tb-painter')).toHaveClass(/on/);
  await clickCite(r);
  await expect(title(r)).toHaveValue('另一篇');
  await expect(page.getByTestId('tb-painter')).not.toHaveClass(/on/);
  await expect(page.getByTestId('cite-trail')).toHaveCount(0);

  // 历史版本：再改一次、保存，旧版本的预览里引用照样显示成字，但点了没有反应
  // （把光标放进正文要点在文字上：这一行的正中间现在是一处引用，点上去就跳走了）
  await row(r, '读后感').click();
  await expect(title(r)).toHaveValue('读后感');
  await clickOn(r, '想起');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.type('，后来又补了一句');
  await save(r);
  await page.getByTestId('open-history').click();
  const dlg = page.getByTestId('dlg-history');
  await dlg.locator('.history-item[data-kind="version"]').last().click();
  await expect(dlg.locator('.history-doc')).toHaveText('想起那天（2026年12月5日）的事（2026年12月5日）');
  await dlg.locator('.history-doc .jp-cite').first().click();
  await expect(dlg).toBeVisible();
  await expect(title(r)).toHaveValue('读后感');
  await expect(dlg.locator('.history-doc .jp-cite').first()).toHaveJSProperty('title', ''); // 没有“点击前往原文”的提示
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);

  // 关掉这个文件，在同一个窗口里新建另一个文件再粘贴：上一个文件里被引的原文不会跟着粘进来。
  // （粘进来的两处都指着这个文件里没有的文章；它们要是还记着那段话，再复制出去时就会带着号码。）
  await sendCommand(r, 'closeFile');
  await expect(page.getByTestId('welcome-new')).toBeVisible();
  await createFile(r, r.file('另一本.jp'));
  await writeArticle(r, '另一本里的一篇', '');
  await paste(copied);
  await expect(cites(r)).toHaveText(['（引用的文章已不存在）', '（引用的文章已不存在）']);
  const again = await copyAll();
  expect(again.html.match(/data-jp-cite=/g)).toHaveLength(2);
  expect(again.html).not.toContain('data-ticket');
});

test('英文界面：菜单、提示、日期和括号都是英文的写法', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;
  await writeArticle(r, 'A Weekend by the Sea', 'The waves were high and so was the wind.', 'Diary');
  await setDate(r, '2026-12-05T18:40');
  await dragOver(r, 'waves were high');
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('tb-cite')).toHaveAttribute('title', 'Citation');
  await expect(page.getByTestId('cite-copy')).toContainText('Copy as Citation: Selected Passage');
  await page.getByTestId('cite-copy').click();
  await expect(page.locator('.toast')).toContainText('Citation copied: the selected passage in “A Weekend by the Sea”.');

  await writeArticle(r, 'Afterthoughts', 'I keep thinking of that day ');
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-held')).toHaveText('Copied: “waves were high” in “A Weekend by the Sea”');
  await expect(page.getByTestId('cite-style-title')).toHaveText('Show new citations as');
  await page.getByTestId('cite-paste').click();
  await expect(cites(r)).toHaveText(['(Dec 5, 2026)']);
  await page.getByTestId('tb-cite').click();
  await expect(page.getByTestId('cite-style-title')).toHaveText('Show this citation as');
  await page.getByTestId('cite-show-both').click();
  await expect(cites(r)).toHaveText(['(“A Weekend by the Sea”, Dec 5, 2026)']);
  await page.getByTestId('cite-paren').click();
  await expect(cites(r)).toHaveText(['“A Weekend by the Sea” (Dec 5, 2026)']);
  await page.keyboard.press('Escape');

  await clickCite(r);
  await expect(title(r)).toHaveValue('A Weekend by the Sea');
  await expect(doc(r).locator('.jp-cited')).toHaveText('waves were high');
  await expect(page.getByTestId('cite-back')).toHaveText('Back to “Afterthoughts”');
  await clickMenu(r, 'Entry', 'Back to Citation');
  await expect(title(r)).toHaveValue('Afterthoughts');
});
