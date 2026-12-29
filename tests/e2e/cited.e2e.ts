/**
 * 被引用：在真实的应用里走一遍——标题下面的“被引 3”、每年的柱状图、引用它的地方，点一处跳过去、“返回”又回到列表；
 * 被引排名；进出回收站、永久删除；存盘再打开；英文界面；窗口小、年份多、名字长的时候。
 * 怎么数见 tests/renderer/cited.test.ts，在哪儿引的见 tests/unit/cite.test.ts。
 */

import { expect, test } from '@playwright/test';
import { clickMenu, createFile, doc, generateFile, launch, MOD, openFile, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const row = (title: string) => r.page.getByTestId('article-row').filter({ has: r.page.locator('.row-title-text', { hasText: title }) });
const title = () => r.page.getByTestId('title-input');
const pill = () => r.page.getByTestId('cited-pill');
const dialog = () => r.page.getByTestId('dlg-cited');
const ranking = () => r.page.getByTestId('dlg-ranking');
const places = () => r.page.getByTestId('cited-place');
const ranks = () => r.page.getByTestId('cited-rank');
const back = () => r.page.getByTestId('cite-back');

async function open(name: string): Promise<void> {
  await row(name).click();
  await expect(title()).toHaveValue(name);
}

/** 把光标放到正文末尾：点正文下面的空白处（点在正文中间，可能正好点到一处引用上，就跳走了）。 */
const toEnd = () => r.page.locator('.page-fill').click();

/** 新建一篇，固有时间定在 day。text 里的“※”是一处引用（引的是事先复制好的那篇）。 */
async function write(name: string, day: string, text: string): Promise<void> {
  const { page } = r;
  await writeArticle(r, name, '');
  for (const [i, part] of text.split('※').entries()) {
    if (i > 0) await page.keyboard.press(`${MOD}+k`);
    if (part) await page.keyboard.insertText(part);
  }
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill(`${day}T20:00`);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inherent-menu')).toHaveCount(0);
}

/** “周末去了海边”被四篇引用：2022 年一篇，2023 年两篇（“一年以后”引了两处，第二处在很后面），2024 年一篇。“一年以后”又被“搬家”引用。 */
async function fourCiting(): Promise<void> {
  const { page } = r;
  await write('周末去了海边', '2022-12-05', '浪很大，风也很大。');
  await expect(pill()).toHaveCount(0); // 还没有谁引用它：不显示
  await page.keyboard.press(`${MOD}+Shift+k`);
  await write('冬夜读书', '2022-12-20', '下雪天这样安静，想起在海边的那个下午※。');
  await write('一年以后', '2023-12-05', '又去了海边。和去年※不一样。');
  await toEnd();
  for (let i = 1; i <= 40; i++) {
    await page.keyboard.press('Enter');
    await page.keyboard.insertText(`第 ${i} 行：路上的事。`);
  }
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('重读那天写的');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.insertText('，每一句都在舍不得。');
  await write('婚礼', '2023-06-18', '小林说以后每年都要来一次※。');
  await open('一年以后');
  await page.keyboard.press(`${MOD}+Shift+k`);
  await write('搬家', '2024-03-02', '找到一个贝壳，是第二次去的时候※捡的。');
  await open('周末去了海边');
  await page.keyboard.press(`${MOD}+Shift+k`);
  await open('搬家');
  await toEnd();
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('第一次');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.insertText('什么也没捡。');
  await open('周末去了海边');
  await expect(pill()).toHaveText('被引 4');
}

test('点开“被引 4”：每年一根柱子，下面是引用它的地方；点一处就到那里，标着、看得见；“返回”又回到列表的那一行', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await fourCiting();
  await save(r);

  // 一出来就是完整的：不会先矮着，等引用的地方取来了又长高一截
  const heights = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('[data-testid="cited-pill"]')!.click();
    const seen = new Set<number>();
    for (let i = 0; i < 20; i++) {
      await new Promise((done) => requestAnimationFrame(done));
      const box = document.querySelector('[data-testid="dlg-cited"]')?.getBoundingClientRect();
      if (box) seen.add(box.height);
    }
    return [...seen];
  });
  expect(heights).toHaveLength(1);
  await expect(page.getByTestId('cited-count')).toHaveText('2022年12月5日 周一 · 被 4 篇文章引用');
  // 柱子：从最早的一年到今年，高低和篇数成比例
  const bars = await page.getByTestId('cited-years').locator('button').evaluateAll((els) =>
    els.map((el) => ({ text: (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim(), height: el.querySelector('i')?.getBoundingClientRect().height ?? 0 })),
  );
  expect(bars.slice(0, 3).map((b) => b.text)).toEqual(['1 2022', '2 2023', '1 2024']);
  expect(bars.at(-1)?.text).toBe(String(new Date().getFullYear()));
  expect(bars[1]!.height).toBeCloseTo(bars[0]!.height * 2, 0);
  expect(bars[2]!.height).toBe(bars[0]!.height);
  // 新的在前；一篇里引了两处的，两处都列着
  await expect(page.getByTestId('cited-row').locator('.cited-title')).toHaveText(['搬家', '一年以后', '婚礼', '冬夜读书']);
  await expect(places().locator('.cited-text')).toHaveText([
    '第一次（2022年12月5日）什么也没捡。',
    '又去了海边。和去年（2022年12月5日）不一样。',
    '重读那天写的（2022年12月5日），每一句都在舍不得。',
    '小林说以后每年都要来一次（2022年12月5日）。',
    '下雪天这样安静，想起在海边的那个下午（2022年12月5日）。',
  ]);

  // 点第二处：在那篇很后面的地方
  await places().nth(2).click();
  await expect(title()).toHaveValue('一年以后');
  await expect(dialog()).toHaveCount(0);
  const marked = doc(r).locator('.jp-cited');
  await expect(marked).toHaveCount(1);
  await expect(marked).toHaveText('（2022年12月5日）');
  await expect(marked).toBeInViewport({ ratio: 1 });
  expect(await marked.evaluate((el) => el.closest('p')!.textContent)).toContain('重读那天写的');
  await expect(row('一年以后')).toHaveClass(/active/);
  await expect(doc(r)).toBeFocused();
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);

  // 返回：回到原来那篇，列表又打开着，停在刚才点的那一行
  await expect(back()).toHaveText('返回《周末去了海边》的被引列表');
  await back().click();
  await expect(title()).toHaveValue('周末去了海边');
  await expect(dialog()).toBeVisible();
  await expect(places().nth(2)).toBeFocused();
  await expect(places().nth(2)).toBeInViewport({ ratio: 1 });
  await expect(places().nth(2)).toHaveCSS('background-color', 'rgb(221, 230, 243)');
  await expect(back()).toHaveCount(0);

  // 用键盘也一样：回车跳过去，⌘[ 回来；关掉对话框，光标在正文里
  await page.keyboard.press('Enter');
  await expect(title()).toHaveValue('一年以后');
  await page.keyboard.press(`${MOD}+[`);
  await expect(dialog()).toBeVisible();
  await expect(places().nth(2)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);
  await expect(doc(r)).toBeFocused();
  await expect(title()).toHaveValue('周末去了海边');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);

  // 存盘、重新打开：引用它的还是那几篇
  await r.close();
  r = await launch({ dir: r.dir });
  await openFile(r);
  await open('周末去了海边');
  await expect(pill()).toHaveText('被引 4');
  await pill().click();
  await expect(places()).toHaveCount(5);
});

test('点一根柱子只看那一年的，再点一下、或者点小标签上的叉又都列出来；跳走再回来，还是那一年', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await fourCiting();
  await pill().click();
  const rows = page.getByTestId('cited-row').locator('.cited-title');
  await page.getByTestId('cited-year-2023').click();
  await expect(rows).toHaveText(['一年以后', '婚礼']);
  await expect(page.getByTestId('cited-chip')).toHaveText('2023年');
  await page.getByTestId('cited-year-2024').click();
  await expect(rows).toHaveText(['搬家']);
  await page.getByTestId('cited-year-2024').click();
  await expect(rows).toHaveCount(4);
  await expect(page.getByTestId('cited-chip')).toHaveCount(0);

  await page.getByTestId('cited-year-2023').click();
  await places().nth(2).click();
  await expect(title()).toHaveValue('婚礼');
  await back().click();
  await expect(rows).toHaveText(['一年以后', '婚礼']);
  await page.getByTestId('cited-chip').locator('button').click();
  await expect(rows).toHaveCount(4);
  // 一篇都没有的年份点不了
  await expect(page.getByTestId(`cited-year-${new Date().getFullYear()}`)).toBeDisabled();
});

test('被引排名：菜单、工具栏上都能打开；多的在前；点一篇看谁引用了它，再退回来；从那里打开这篇文章', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '第一篇', '还没有谁引用谁。');
  await clickMenu(r, '文章', '被引排名…');
  await expect(ranking()).toHaveText('被引排名还没有文章被引用过。');
  await page.keyboard.press('Escape');

  await fourCiting();
  await page.getByTestId('tb-cite').click();
  await page.getByTestId('cite-ranking').click();
  await expect(page.getByTestId('cite-menu')).toHaveCount(0);
  await expect(ranks().locator('.cited-title')).toHaveText(['周末去了海边', '一年以后']);
  await expect(ranks().locator('.cited-no')).toHaveText(['1', '2']);
  await expect(ranks().locator('.cited-times')).toHaveText(['4', '1']);
  const widths = await ranks().locator('.stats-bar i').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  expect(widths[0]).toBeCloseTo(widths[1]! * 4, 0);

  // 点一篇：谁引用了它；退回来，停在刚才那一行
  await ranks().nth(1).click();
  await expect(page.getByTestId('cited-entry')).toHaveText('一年以后');
  await expect(places().locator('.cited-text')).toHaveText(['找到一个贝壳，是第二次去的时候（2023年12月5日）捡的。']);
  await page.getByTestId('cited-to-ranking').click();
  await expect(ranks().nth(1)).toBeFocused();

  // 从那里打开这篇文章；返回，又是它的列表
  await ranks().nth(1).click();
  await page.getByTestId('cited-entry').click();
  await expect(title()).toHaveValue('一年以后');
  await expect(doc(r).locator('.jp-cited')).toHaveCount(0);
  await back().click();
  await expect(title()).toHaveValue('周末去了海边');
  await expect(page.getByTestId('cited-entry')).toHaveText('一年以后');
  // 已经在屏幕上的那一篇：点它的标题只是关掉对话框
  await page.getByTestId('cited-to-ranking').click();
  await ranks().nth(0).click();
  await page.getByTestId('cited-entry').click();
  await expect(dialog()).toHaveCount(0);
  await expect(title()).toHaveValue('周末去了海边');
  await expect(back()).toHaveCount(0);
});

test('习惯双击的人：第二下落在新露出来的东西上，不算——不会跳到别的文章去，也不会把对话框关掉', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await fourCiting();
  // 排名里双击一行：打开的是它的被引列表；第二下正落在列表里的某一行上
  await sendCommand(r, 'showRanking');
  await ranks().first().dblclick();
  await expect(places()).toHaveCount(5);
  await page.waitForTimeout(300);
  await expect(dialog()).toBeVisible();
  await expect(title()).toHaveValue('周末去了海边');
  // 列表里双击一处：对话框收起，第二下落在底下的文章列表上
  const at = (await places().nth(3).boundingBox())!;
  await page.mouse.dblclick(at.x + 12, at.y + at.height / 2);
  await expect(title()).toHaveValue('婚礼');
  await page.waitForTimeout(300);
  await expect(title()).toHaveValue('婚礼');
  await expect(back()).toHaveText('返回《周末去了海边》的被引列表');
  // 之后另外点的一下照常算
  await row('搬家').click();
  await expect(title()).toHaveValue('搬家');
});

test('回收站里的文章不算；永久删除一篇还被引用着的，问的时候会说一声', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await fourCiting();
  await open('婚礼');
  await sendCommand(r, 'trashArticle');
  await open('周末去了海边');
  await expect(pill()).toHaveText('被引 3');
  await toEnd();
  await pill().click();
  await expect(page.getByTestId('cited-row')).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(doc(r)).toBeFocused(); // 看完关掉，光标还在正文里，接着写

  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await open('周末去了海边');
  await expect(pill()).toHaveText('被引 3');
  // 它自己进了回收站，排名里就没有它
  await sendCommand(r, 'showRanking');
  await expect(ranks().locator('.cited-title')).toHaveText(['一年以后']);
  await page.keyboard.press('Escape');
  await r.queueAnswer(1);
  await page.getByTestId('purge-article').click();
  await expect.poll(async () => (await r.shownMessages()).at(-1)?.detail).toContain('还有 3 篇文章引用着它。删除之后，那些引用会显示成“引用的文章已不存在”。');
  await page.getByTestId('restore-article').click();
  await sendCommand(r, 'showRanking');
  await expect(ranks().first()).toContainText('周末去了海边');
});

test('英文界面', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;
  await writeArticle(r, 'A Weekend by the Sea', 'The wind was strong.', 'Diary');
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2022-12-05T18:40');
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${MOD}+Shift+k`);
  await writeArticle(r, 'One Year Later', 'Back at the sea ');
  await page.keyboard.press(`${MOD}+k`);
  await page.keyboard.insertText('.');
  await open('A Weekend by the Sea');
  await expect(pill()).toHaveText('Cited by 1');
  await expect(pill()).toHaveAttribute('title', '1 entry cites this one. Click to see which');
  await pill().click();
  await expect(dialog().locator('h2')).toHaveText('Cited By');
  await expect(page.getByTestId('cited-count')).toHaveText('Mon, Dec 5, 2022 · Cited by 1 entry');
  await expect(places().locator('.cited-text')).toHaveText('Back at the sea (Dec 5, 2022).');
  await places().click();
  await expect(back()).toHaveText('Back to the Entries Citing “A Weekend by the Sea”');
  await clickMenu(r, 'Entry', 'Most Cited…');
  await expect(ranking().locator('h2')).toHaveText('Most Cited');
  await expect(ranks()).toHaveCount(1);
});

test('窗口最小、二十来年都有人引用、标题很长：什么都不伸到对话框外面；柱子横着滚，先看最近的几年', async () => {
  r = await launch();
  const { page } = r;
  await openFile(r, generateFile(r, 900));
  await expect(page.getByTestId('workspace')).toBeVisible();
  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(400, 300)); // 小到最小为止
  await sendCommand(r, 'showRanking');
  await ranks().first().click();
  await page.getByTestId('cited-entry').click();
  await title().fill('很长很长的标题'.repeat(30));
  await back().click();
  await expect(places().first()).toBeVisible();

  const fits = () =>
    page.evaluate(() => {
      const modal = document.querySelector('.modal')!;
      const box = modal.getBoundingClientRect();
      const body = modal.querySelector('.modal-body')!;
      const wide = [...body.querySelectorAll('*')].filter((el) => !el.closest('.cited-years') && el.getBoundingClientRect().right > box.right).length;
      return { inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight, sideways: body.scrollWidth - body.clientWidth, wide };
    });
  expect(await fits()).toEqual({ inside: true, sideways: 0, wide: 0 });
  const chart = await page.getByTestId('cited-years').evaluate((el) => ({ hidden: el.scrollWidth - el.clientWidth, left: el.scrollLeft }));
  expect(chart.hidden).toBeGreaterThan(50);
  expect(Math.abs(chart.left - chart.hidden)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId(`cited-year-${new Date().getFullYear()}`)).toBeInViewport({ ratio: 1 });
  await page.getByTestId('cited-to-ranking').click();
  await expect(ranks().first()).toBeVisible();
  expect(await fits()).toEqual({ inside: true, sideways: 0, wide: 0 });
  // 没有标题的，后面跟着正文开头
  await expect(ranks().filter({ hasText: '无标题' }).first().locator('.cited-title')).toHaveText(/^无标题 · .{4,}/);
});
