import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { doc, launch, openFile, ROOT, save, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const COUNT = 10_000;

test('一万篇文章的文件：打开、浏览、检索、保存都保持流畅', async () => {
  test.setTimeout(240_000);
  r = await launch();
  const { page } = r;
  const file = r.file('big.jp');
  execFileSync('npx', ['vitest', 'run', 'tests/unit/generate.test.ts'], {
    cwd: ROOT,
    env: { ...process.env, JOURNAL_PAD_GEN_OUT: file, JOURNAL_PAD_GEN_COUNT: String(COUNT) },
    stdio: 'ignore',
  });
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
      `标签筛选 ${filterMs}ms；保存 ${saveMs}ms；主进程内存 ${mem}MB`,
  );
  expect(openMs).toBeLessThan(5000);
  expect(saveMs).toBeLessThan(3000);
  expect(singleMs).toBeLessThan(5000);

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
