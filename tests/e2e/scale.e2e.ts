import { expect, test } from '@playwright/test';
import { stat } from 'node:fs/promises';
import { doc, generateFile, launch, openFile, save, sendCommand, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const COUNT = 10_000;

test('一万篇文章的文件：打开、浏览、检索、保存都保持流畅', async () => {
  test.setTimeout(240_000);
  r = await launch();
  const { page } = r;
  const file = generateFile(r, COUNT);
  const size = (await stat(file)).size;

  // 打开
  await r.queueOpen(file);
  await page.getByTestId('welcome-open').click();
  await page.getByTestId('pw-input').fill('correct-horse-battery');
  const t0 = Date.now();
  await page.getByTestId('pw-submit').click();
  await expect(page.getByTestId('workspace')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('list-count')).toHaveText(`${COUNT} 篇`);
  await expect(page.locator('.page-body .jp-doc')).not.toHaveText('');
  const openMs = Date.now() - t0;

  // 列表是虚拟滚动的：DOM 里只有可见的那几十行
  expect(await page.getByTestId('article-row').count()).toBeLessThan(80);
  const list = page.getByTestId('article-list');
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(page.getByTestId('article-row').last()).toBeVisible();
  expect(await page.getByTestId('article-row').count()).toBeLessThan(80);
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  await expect(page.getByTestId('article-row').first()).toBeVisible();

  // 滚到一半时换成按字数排序：从最长的看起，而不是停在中间；换个方向，就从最短的看起
  const words = async (): Promise<number[]> =>
    (await page.locator('.row-words').allTextContents()).slice(0, 10).map((text) => Number(text.replace(/\D/g, '')));
  await page.getByTestId('sort-key').selectOption('words');
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
  const longest = await words();
  expect(longest).toEqual([...longest].sort((a, b) => b - a));
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  await expect.poll(async () => (await words())[0]!).toBeLessThan(longest[0]!);
  await page.getByTestId('sort-dir').click();
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
  const shortest = await words();
  expect(shortest).toEqual([...shortest].sort((a, b) => a - b));
  expect(shortest[0]!).toBeLessThan(longest[0]!);
  await page.getByTestId('sort-dir').click();
  await page.getByTestId('sort-key').selectOption('inherent');

  // 检索：罕见词只在一篇里
  const search = page.getByTestId('search-input');
  let t = Date.now();
  await search.fill('紫电青霜');
  await expect(page.getByTestId('search-summary')).toHaveText('找到 1 篇，正文共 1 处', { timeout: 20_000 });
  const rareMs = Date.now() - t;
  // 常见词
  t = Date.now();
  await search.fill('时间');
  await expect(page.getByTestId('search-summary')).toContainText(/找到 \d{3,} 篇/, { timeout: 20_000 });
  const commonMs = Date.now() - t;
  const summary = await page.getByTestId('search-summary').textContent();
  // 单字，几乎每篇都有
  t = Date.now();
  await search.fill('的');
  await expect(page.getByTestId('search-summary')).toContainText(/找到 \d{4,} 篇/, { timeout: 20_000 });
  const singleMs = Date.now() - t;
  await search.fill('');
  await expect(page.getByTestId('list-count')).toHaveText(`${COUNT} 篇`);

  // 筛选
  t = Date.now();
  await page.getByTestId('nav-tag-旅游').click();
  await expect(page.getByTestId('list-count')).not.toHaveText(`${COUNT} 篇`);
  const filterMs = Date.now() - t;
  await page.getByTestId('nav-tag-旅游').click();

  // 整个文件的统计：两种看法都马上出来
  t = Date.now();
  await page.getByTestId('list-foot').click();
  await expect(page.getByTestId('stats-longest').locator('button')).toHaveCount(5);
  const statsMs = Date.now() - t;
  t = Date.now();
  await page.getByTestId('stats-basis-writing').click();
  await expect(page.getByTestId('stats-year-total')).toContainText('写了');
  const writingMs = Date.now() - t;
  await page.keyboard.press('Escape');

  // 被引排名，和被引得最多的那篇被谁引用
  t = Date.now();
  await sendCommand(r, 'showRanking');
  await expect(page.getByTestId('cited-rank').first()).toBeVisible();
  const rankingMs = Date.now() - t;
  expect(await page.getByTestId('cited-rank').count()).toBeGreaterThan(1000);
  const most = Number(await page.locator('.cited-times').first().textContent());
  expect(most).toBeGreaterThan(100);
  t = Date.now();
  await page.getByTestId('cited-rank').first().click();
  await expect(page.getByTestId('cited-row')).toHaveCount(most);
  const citedMs = Date.now() - t;
  await page.keyboard.press('Escape');

  // 改一篇并保存
  await page.getByTestId('article-row').first().click();
  await doc(r).click();
  await page.keyboard.type('在一万篇文章里改动这一篇。');
  t = Date.now();
  await save(r);
  const saveMs = Date.now() - t;

  const mem = await r.app.evaluate(() => Math.round(process.memoryUsage().rss / 1e6));
  console.log(
    `[scale] 文件 ${(size / 1e6).toFixed(1)}MB；打开 ${openMs}ms；检索 罕见词 ${rareMs}ms / 常见词 ${commonMs}ms（${summary}）/ 单字 ${singleMs}ms；` +
      `标签筛选 ${filterMs}ms；统计 ${statsMs}ms / 按实际动笔 ${writingMs}ms；被引排名 ${rankingMs}ms / 被引列表（${most} 篇）${citedMs}ms；保存 ${saveMs}ms；主进程内存 ${mem}MB`,
  );
  expect(openMs).toBeLessThan(5000);
  expect(saveMs).toBeLessThan(3000);
  expect(singleMs).toBeLessThan(5000);
  expect(statsMs).toBeLessThan(1000);
  expect(writingMs).toBeLessThan(1000);
  expect(rankingMs).toBeLessThan(1000);
  expect(citedMs).toBeLessThan(1000);

  // 重开确认改动落盘
  await r.close();
  const r2 = await launch({ dir: r.dir });
  try {
    await openFile(r2, file, 'correct-horse-battery');
    await expect(r2.page.getByTestId('list-count')).toHaveText(`${COUNT} 篇`);
    await r2.page.getByTestId('search-input').fill('在一万篇文章里改动这一篇');
    await expect(r2.page.getByTestId('search-summary')).toHaveText('找到 1 篇，正文共 1 处', { timeout: 20_000 });
  } finally {
    await r2.cleanup();
  }
});

test('滚到下面再换排序、换方向：就在那一下回到顶上，画着的是头几行，中间没有空着的一拍', async () => {
  r = await launch();
  const { page } = r;
  await openFile(r, generateFile(r, 300), 'correct-horse-battery');
  await expect(page.getByTestId('list-count')).toHaveText('300 篇');
  const list = page.getByTestId('article-list');
  /** 滚到底，等画出来，再换排序（或者方向）：就在那一下，列表滚在哪儿、眼前画着几行。 */
  const fromBottom = async (change: 'words' | 'direction'): Promise<{ scrollTop: number; rows: number }> => {
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByTestId('article-row').last()).toBeInViewport();
    return list.evaluate(async (el, change) => {
      const sortKey = document.querySelector<HTMLSelectElement>('[data-testid="sort-key"]')!;
      if (change === 'direction') document.querySelector<HTMLElement>('[data-testid="sort-dir"]')!.click();
      else {
        sortKey.value = change;
        sortKey.dispatchEvent(new Event('change', { bubbles: true }));
      }
      await Promise.resolve(); // 界面这就改好了；浏览器还没有机会重画，也没有机会告诉页面“滚动了”
      const { top, bottom } = el.getBoundingClientRect();
      const inView = [...el.querySelectorAll('[data-testid="article-row"]')].filter((row) => {
        const box = row.getBoundingClientRect();
        return box.bottom > top && box.top < bottom;
      });
      return { scrollTop: el.scrollTop, rows: inView.length };
    }, change);
  };
  for (const change of ['words', 'direction'] as const) {
    const now = await fromBottom(change);
    expect(now.scrollTop, change).toBe(0);
    expect(now.rows, change).toBeGreaterThan(3);
  }
});
