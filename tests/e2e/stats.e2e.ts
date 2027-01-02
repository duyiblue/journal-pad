/** 字数统计：状态栏上点开的明细、列表里的合计和小计、历史版本的增减、整个文件的统计。 */
import { expect, test, type Locator } from '@playwright/test';
import { addTag, answerPrompt, clickMenu, createFile, doc, launch, rowTitles, save, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

/** 明细里某一行的数：全文的；选中了文字时，后面跟着选中部分的。 */
const stat = (key: string): Locator => r.page.getByTestId(`stat-${key}`).locator('td:not(.stats-bar)');

/** 把屏幕上这篇文章的固有时间改成某一天。 */
async function setDate(day: string): Promise<void> {
  const { page } = r;
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill(`${day}T09:00`);
  await page.keyboard.press('Escape');
}

/** 三篇文章：两篇 2026 年 11 月的（3 字、8 字），一篇 2025 年 3 月的（5 字）；后两篇带着标签“旅游”。 */
async function threeArticles(): Promise<void> {
  const { page } = r;
  await writeArticle(r, '短的', '三个字');
  await setDate('2026-11-05');
  await writeArticle(r, '长的', '这一篇有八个字。');
  await addTag(r, '旅游');
  await setDate('2026-11-20');
  await page.getByTestId('add-category').click();
  await answerPrompt(r, '随感');
  await writeArticle(r, '中等', '五个字呢。');
  await page.getByTestId('meta-category').selectOption({ label: '随感' });
  await addTag(r, '旅游');
  await setDate('2025-03-01');
  await expect(page.getByTestId('list-foot')).toHaveText('3 篇 · 共 16 字');
}

test('点状态栏上的字数：看明细；选中了文字时两列并排；关掉之后光标和选区都还在原处', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '标题不算', '他说：“等等……”然后用 TypeScript 写了 3 行。');
  const count = page.getByTestId('word-count');
  const dialog = page.getByTestId('dlg-stats');
  await expect(count).toHaveText('18 字');

  await count.click();
  const expected = { words: 18, han: 10, punct: 6, latin: 1, numbers: 1, 'words-no-punct': 12, chars: 27, 'chars-with-spaces': 31, paragraphs: 1, sentences: 1 };
  for (const [key, value] of Object.entries(expected)) await expect(stat(key), key).toHaveText([String(value)]);
  await expect(page.getByTestId('stat-other')).toHaveCount(0); // 没有假名之类的，就不列这一行
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // 焦点回到了正文里：按着 Shift 往回选“ 行。”这三个字符
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect(count).toHaveText('已选 2 / 18 字');
  await count.click();
  await expect(stat('words')).toHaveText(['18', '2']);
  await expect(stat('punct')).toHaveText(['6', '1']);
  await expect(stat('chars-with-spaces')).toHaveText(['31', '3']);
  await page.keyboard.press('Escape');
  await expect(count).toHaveText('已选 2 / 18 字');
  await page.keyboard.type('页');
  await expect(doc(r)).toHaveText('他说：“等等……”然后用 TypeScript 写了 3页');

  // 菜单里也能打开；只是看，不会多出没保存的修改
  await save(r);
  await clickMenu(r, '文章', '字数统计…');
  await expect(dialog).toBeVisible();
  await page.getByTestId('stats-tab-file').click();
  await expect(page.getByTestId('stats-total')).toHaveText('17');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
});

test('点对话框外面也关掉，点的那一下不会落到后面的页面上；只有按下和松开都在外面才算', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '甲', '甲的正文');
  for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowLeft'); // 选中“正文”
  const count = page.getByTestId('word-count');
  const dialog = page.getByTestId('dlg-stats');
  // 人是看到状态栏上写着选中了两个字才去点的。键一按完、十毫秒之内就点，浏览器还没来得及把新的选区告诉编辑器，
  // 焦点一进对话框，它就不再听了：统计的、关掉之后留着的都是少一个字的选区。手做不到这么快，测试做得到。
  await expect(count).toHaveText('已选 2 / 4 字');
  const middle = async (target: Locator): Promise<[number, number]> => {
    const box = (await target.boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2];
  };
  // 窗口左下角的“回收站”：对话框盖不到它。点穿了的话，列表会换成回收站
  const outside = await middle(page.getByTestId('nav-trash'));

  // 双击状态栏上的字数：第一下打开对话框，第二下已经落在它外面，不能又把它关掉
  await page.mouse.dblclick(...(await middle(count)));
  await expect(dialog).toBeVisible();
  const inside = await middle(dialog.locator('h2'));
  await page.mouse.click(...inside);
  await expect(dialog).toBeVisible();
  for (const [from, to] of [
    [inside, outside],
    [outside, inside],
  ] as const) {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
  }

  await page.mouse.click(...outside);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('list-foot')).toHaveText('1 篇 · 共 4 字');
  // 光标和选区都还在原处，可以接着写
  await expect(count).toHaveText('已选 2 / 4 字');
  await page.keyboard.type('文章');
  await expect(doc(r)).toHaveText('甲的文章');
});

test('列表：底部的总字数跟着筛选和搜索变，每个月有小计；可以按字数排序', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await threeArticles();
  const foot = page.getByTestId('list-foot');
  await expect(page.locator('.list-group')).toHaveText(['2026年11月2 篇 · 11 字', '2025年3月1 篇 · 5 字']);
  await expect(page.locator('.row-words')).toHaveCount(0);

  await page.getByTestId('nav-tag-旅游').click();
  await expect(foot).toHaveText('2 篇 · 共 13 字');
  await page.getByTestId('search-input').fill('八个字');
  await expect(foot).toHaveText('1 篇 · 共 8 字');
  await page.getByTestId('search-input').fill('');
  await page.getByTestId('nav-tag-旅游').click();

  await page.getByTestId('sort-key').selectOption('words');
  await expect(page.locator('.row-words')).toHaveText(['8 字', '5 字', '3 字']);
  expect(await rowTitles(r)).toEqual(['长的', '中等', '短的']);
  await expect(page.locator('.list-group')).toHaveCount(0);
  await expect(page.getByTestId('sort-dir')).toHaveAttribute('title', '当前：从多到少（点击切换）');
  await page.getByTestId('sort-dir').click();
  await expect(page.locator('.row-words')).toHaveText(['3 字', '5 字', '8 字']);
});

test('历史版本：每一条都写着字数，以及比前一版多了、少了几个字', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '改来改去', '四个字呀');
  await save(r);
  await page.keyboard.type('再加三');
  await save(r);
  for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await page.getByTestId('open-history').click();
  const items = page.getByTestId('dlg-history').locator('.history-item');
  await expect(items).toHaveCount(3);
  for (const [i, [label, words]] of [
    ['正在编辑（尚未保存）', '2 字（−5）'],
    ['上次保存的版本', '7 字（+3）'],
    ['', '4 字 · 可恢复'],
  ].entries()) {
    await expect(items.nth(i)).toContainText(label!);
    await expect(items.nth(i).locator('.history-sub').last()).toHaveText(words!);
  }
});

test('整个文件：合计、每月每天、各类别和标签、最长的几篇；点一篇就打开它', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await threeArticles();
  await page.getByTestId('list-foot').click();
  await expect(page.getByTestId('stats-scope-all')).toHaveCount(0); // 列表没有筛选过，没有“当前列表”可选
  for (const [key, value] of Object.entries({ entries: 3, total: 16, average: 5, days: 3 })) {
    await expect(page.getByTestId(`stats-${key}`), key).toHaveText(String(value));
  }

  // 一年里的每月、每天；指着哪天就写出哪天
  const readout = page.getByTestId('stats-readout');
  await expect(page.getByTestId('stats-year')).toHaveText('2026年');
  await expect(page.getByTestId('stats-year-total')).toHaveText('2 篇，11 字');
  await expect(page.getByTestId('stats-month-11')).toHaveText('1111月');
  await expect(page.getByTestId('stats-month-10')).toHaveText('10月');
  await page.locator('[data-day="2026-11-20"]').hover();
  await expect(readout).toHaveText('2026年11月20日 周五：1 篇，8 字');
  await page.locator('[data-day="2026-11-21"]').hover();
  await expect(readout).toHaveText('2026年11月21日 周六：没有');
  await page.getByTestId('stats-month-11').hover();
  await expect(readout).toHaveText('2026年11月：2 篇，11 字');
  await expect(page.locator('[data-day][data-level="0"]')).toHaveCount(363);
  await page.getByTestId('stats-year-prev').click();
  await expect(page.getByTestId('stats-year')).toHaveText('2025年');
  await expect(page.getByTestId('stats-year-total')).toHaveText('1 篇，5 字');
  await expect(page.getByTestId('stats-year-prev')).toBeDisabled();

  // 按实际动笔：都是今天写的
  await page.getByTestId('stats-basis-writing').click();
  const today = await page.evaluate(() => new Date().getFullYear());
  await expect(page.getByTestId('stats-year')).toHaveText(`${today}年`);
  await expect(page.getByTestId('stats-year-total')).toHaveText('写了 16 字');
  await page.getByTestId('stats-basis-date').click();

  await expect(page.getByTestId('stats-categories').locator('tbody tr')).toHaveText(['日记211', '随感15']);
  await expect(page.getByTestId('stats-tags').locator('tbody tr')).toHaveText(['旅游213']);
  const longest = page.getByTestId('stats-longest').locator('button');
  await expect(longest).toHaveText(['长的2026-11-208 字', '中等2025-03-015 字', '短的2026-11-053 字']);
  await longest.nth(2).click();
  await expect(page.getByTestId('dlg-stats')).toHaveCount(0);
  await expect(page.getByTestId('title-input')).toHaveValue('短的');
});

test('列表筛选过时，可以只统计列表里的；回收站里的文章平时不算，看回收站时才算', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await threeArticles();
  const entries = page.getByTestId('stats-entries');
  const total = page.getByTestId('stats-total');
  await page.getByTestId('nav-tag-旅游').click();
  await page.getByTestId('list-foot').click();
  await expect(page.getByTestId('stats-scope-list')).toHaveAttribute('aria-pressed', 'true');
  await expect(entries).toHaveText('2');
  await expect(total).toHaveText('13');
  await page.getByTestId('stats-scope-all').click();
  await expect(entries).toHaveText('3');

  // 点开一篇现在没列出来的：列表换到看得见它的样子
  await page.getByTestId('stats-longest').locator('button').filter({ hasText: '短的' }).click();
  await expect(page.locator('.article-row.active')).toContainText('短的');
  await expect(page.getByTestId('list-foot')).toHaveText('3 篇 · 共 16 字');

  await clickMenu(r, '文章', '移到回收站');
  await expect(page.getByTestId('list-foot')).toHaveText('2 篇 · 共 13 字');
  await page.getByTestId('nav-trash').click();
  await expect(page.getByTestId('list-foot')).toHaveText('回收站：1 篇 · 共 3 字');
  await page.getByTestId('list-foot').click();
  await expect(total).toHaveText('3');
  await page.getByTestId('stats-scope-all').click();
  await expect(total).toHaveText('13');
});

test('只有一篇还没动笔的新文章：两种看法都能切过去，也都能切回来', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await page.getByTestId('new-article').click();
  await answerPrompt(r, '日记');
  await expect(page.getByTestId('title-input')).toBeFocused();
  await page.getByTestId('list-foot').click();
  await expect(page.getByTestId('stats-year-total')).toHaveText('1 篇，0 字');
  await page.getByTestId('stats-basis-writing').click();
  await expect(page.getByTestId('dlg-stats')).toContainText('还没有写过字。');
  await page.getByTestId('stats-basis-date').click();
  await expect(page.getByTestId('stats-year-total')).toHaveText('1 篇，0 字');
});

test('英文界面的字数统计', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;
  await writeArticle(r, 'Not counted', '“Wait…” she said — don’t go.', 'Diary');
  await setDate('2026-11-20');
  await expect(page.getByTestId('word-count')).toHaveText('6 words');
  await expect(page.getByTestId('list-foot')).toHaveText('1 entry · 6 words');
  await expect(page.locator('.list-group')).toHaveText(['November 20261 entry · 6 words']);
  await page.getByTestId('word-count').click();
  await expect(page.getByTestId('stat-latin')).toHaveText('English words5');
  await expect(page.getByTestId('stat-punct')).toHaveText('Punctuation and symbols1');
  await page.getByTestId('stats-tab-file').click();
  await page.locator('[data-day="2026-11-20"]').hover();
  await expect(page.getByTestId('stats-readout')).toHaveText('Fri, Nov 20, 2026: 1 entry, 6 words');
  await page.getByTestId('stats-basis-writing').click();
  await expect(page.getByTestId('stats-year-total')).toHaveText('6 words written');
});
