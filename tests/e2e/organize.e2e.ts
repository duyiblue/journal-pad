import { expect, test } from '@playwright/test';
import { addTag, answerPrompt, createFile, doc, launch, MOD, openFile, rowTitles, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(async () => {
  await r?.cleanup();
});

test('新文件没有任何类别和标签；第一篇文章要求先建类别', async () => {
  const { page } = r;
  await expect(page.locator('.side-empty', { hasText: '还没有类别' })).toBeVisible();
  await expect(page.locator('.side-empty', { hasText: '还没有标签' })).toBeVisible();
  await page.getByTestId('new-article').click();
  await expect(page.getByTestId('dlg-prompt')).toContainText('先创建一个类别');
  // 取消的话什么也不会创建
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('article-row')).toHaveCount(0);

  await page.getByTestId('new-article').click();
  await answerPrompt(r, '日记');
  await expect(page.getByTestId('nav-category-日记')).toContainText('1');
  await expect(page.getByTestId('meta-category')).toHaveValue(/.+/);
  await expect(page.getByTestId('title-input')).toBeFocused();
});

test('类别：每篇文章恰好一个；新建、切换、筛选、重命名、删除时迁移', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的内容');
  await page.getByTestId('add-category').click();
  await answerPrompt(r, '随感');
  // 同名类别被拒绝
  await page.getByTestId('add-category').click();
  await page.getByTestId('prompt-input').fill('随感');
  await page.getByTestId('prompt-ok').click();
  await expect(page.getByTestId('dlg-prompt')).toContainText('同名');
  await page.keyboard.press('Escape');

  // 在文章上切换类别
  await page.getByTestId('meta-category').selectOption({ label: '随感' });
  await expect(page.getByTestId('nav-category-随感')).toContainText('1');
  await expect(page.getByTestId('nav-category-日记')).toContainText('0');

  // 从文章上直接新建类别并归入
  await page.getByTestId('meta-category').selectOption({ label: '新建类别…' });
  await answerPrompt(r, '事件');
  await expect(page.getByTestId('nav-category-事件')).toContainText('1');
  await expect(page.getByTestId('nav-category-随感')).toContainText('0');
  await expect(page.locator('.article-row .row-cat')).toHaveText('事件');

  // 按类别筛选
  await page.getByTestId('nav-category-日记').click();
  await expect(page.getByTestId('article-row')).toHaveCount(0);
  await expect(page.getByTestId('filter-chips')).toContainText('类别：日记');
  // 在筛选状态下新建：新文章归入这个类别
  await writeArticle(r, '乙', '乙的内容');
  await expect(page.locator('.article-row .row-cat')).toHaveText('日记');
  await page.getByTestId('nav-category-事件').click();
  expect(await rowTitles(r)).toEqual(['甲']);
  await page.getByTestId('nav-all').click();
  await expect(page.getByTestId('article-row')).toHaveCount(2);

  // 管理：重命名
  await page.getByTestId('nav-manage').click();
  const manage = page.getByTestId('dlg-manage');
  const row = (name: string) => manage.locator('.manage-row', { hasText: name });
  await row('事件').getByTitle('重命名').click();
  await manage.locator('.manage-edit input').fill('大事');
  await manage.locator('.manage-edit input').press('Enter');
  await expect(row('大事')).toHaveCount(1);
  await expect(page.getByTestId('nav-category-大事')).toContainText('1');

  // 删除空类别：直接确认
  await r.queueAnswer(0);
  await row('随感').getByTitle('删除').click();
  await expect(row('随感')).toHaveCount(0);

  // 删除有文章的类别：必须指定去向
  await row('大事').getByTitle('删除').click();
  const del = page.getByTestId('dlg-delete-category');
  await expect(del).toContainText('1');
  await del.locator('select').selectOption({ label: '日记' });
  await del.getByRole('button', { name: '移动文章并删除类别' }).click();
  await expect(del).toHaveCount(0);
  await expect(page.getByTestId('nav-category-日记')).toContainText('2');
  await expect(page.getByTestId('nav-category-大事')).toHaveCount(0);

  // 保存后重开仍然如此（由存储层保证，这里只确认可以保存）
  await save(r);
});

test('标签：可以没有、可以多个；多标签筛选的两种方式；删除标签', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '有两个标签');
  await addTag(r, '学校');
  await addTag(r, '工作');
  await writeArticle(r, '乙', '只有一个标签');
  // 选已有的标签
  await page.getByTestId('meta-add-tag').click();
  await page.getByTestId('tag-menu').locator('.menu-item', { hasText: '工作' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('meta-tag')).toHaveText(['工作']);
  await writeArticle(r, '丙', '没有标签');
  await expect(page.getByTestId('meta-tag')).toHaveCount(0);

  await expect(page.getByTestId('nav-tag-学校')).toContainText('1');
  await expect(page.getByTestId('nav-tag-工作')).toContainText('2');

  // 单个标签
  await page.getByTestId('nav-tag-工作').click();
  expect((await rowTitles(r)).sort()).toEqual(['乙', '甲']);
  // 多选：默认“同时满足”
  await page.getByTestId('nav-tag-学校').click({ modifiers: [MOD] });
  expect(await rowTitles(r)).toEqual(['甲']);
  await expect(page.getByTestId('tag-mode')).toHaveText('同时满足');
  await page.getByTestId('tag-mode').click();
  await expect(page.getByTestId('tag-mode')).toHaveText('任一满足');
  expect((await rowTitles(r)).sort()).toEqual(['乙', '甲']);
  // 清除筛选
  await page.getByRole('button', { name: '全部清除' }).click();
  await expect(page.getByTestId('article-row')).toHaveCount(3);

  // 从文章上摘掉一个标签
  await page.getByTestId('article-row').filter({ hasText: '甲' }).click();
  await page.getByTestId('meta-tag').filter({ hasText: '学校' }).getByTitle('移除这个标签').click();
  await expect(page.getByTestId('meta-tag')).toHaveText(['工作']);
  await expect(page.getByTestId('nav-tag-学校')).toContainText('0');

  // 删除标签：从所有文章上摘掉
  await page.getByTestId('nav-manage').click();
  const manage = page.getByTestId('dlg-manage');
  await manage.getByRole('button', { name: /标签/ }).first().click();
  await r.queueAnswer(0);
  await manage.locator('.manage-row', { hasText: '工作' }).getByTitle('删除').click();
  await expect(manage.locator('.manage-row', { hasText: '工作' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('nav-tag-工作')).toHaveCount(0);
  await expect(page.getByTestId('meta-tag')).toHaveCount(0);
});

test('连着勾两个标签，主进程正忙、前一个的回话还没到：两个都勾上', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '别的文章');
  await addTag(r, '学校');
  await addTag(r, '工作');
  await writeArticle(r, '乙', '两个标签都要');
  // 主进程改好了，回话晚一点才到（真实情况：它正忙着别的，比如在存一个很大的文件）
  await r.app.evaluate(({ ipcMain }) => {
    const g = globalThis as unknown as { __metaGate: Promise<void>; __releaseMeta: () => void };
    g.__metaGate = new Promise<void>((res) => (g.__releaseMeta = res));
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const real = handlers.get('jp:invoke')!;
    handlers.set('jp:invoke', async (event: unknown, method: unknown, args: unknown) => {
      const result = await real(event, method, args);
      if (method === 'setArticleMeta') await g.__metaGate;
      return result;
    });
  });
  await page.getByTestId('meta-add-tag').click();
  const menu = page.getByTestId('tag-menu');
  await menu.locator('.menu-item', { hasText: '学校' }).click();
  await menu.locator('.menu-item', { hasText: '工作' }).click(); // 这时“学校”还没打上勾
  await r.app.evaluate(() => (globalThis as unknown as { __releaseMeta: () => void }).__releaseMeta());
  await expect(page.getByTestId('meta-tag')).toHaveText(['学校', '工作']); // 以前：只剩“工作”
  await expect(page.getByTestId('nav-tag-学校')).toContainText('2');
});

test('星：点第几颗就是几颗，再点一下同一颗就没有了；左侧栏按星筛选，可以多选；标星不算修改文章，存进文件重开还在', async () => {
  const { page } = r;
  const star = (n: 1 | 2 | 3) => page.getByTestId(`meta-star-${n}`);
  const on = page.getByTestId('meta-stars').locator('button.on');
  const row = (title: string) => page.getByTestId('article-row').filter({ hasText: title });

  // 新文章没有星；一颗都没标过时，左侧栏不列那几项
  await writeArticle(r, '甲', '甲的内容');
  await expect(on).toHaveCount(0);
  await expect(page.locator('.side-empty', { hasText: '还没有标过星' })).toBeVisible();
  await expect(page.getByTestId('nav-stars-3')).toHaveCount(0);
  // 正写着，点一下标上，光标还在正文里
  await star(2).click();
  await expect(on).toHaveCount(2);
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('，接着写');
  await expect(doc(r)).toHaveText('甲的内容，接着写');
  // 列表里、左侧栏里跟着变；点同一颗就去掉
  await expect(row('甲').getByRole('img', { name: '2 颗星' })).toBeVisible();
  await expect(page.getByTestId('nav-stars-2')).toHaveText('1');
  await star(2).click();
  await expect(on).toHaveCount(0);
  await expect(row('甲').locator('.stars')).toHaveCount(0);
  // 习惯双击的人：标上就是标上了，不会又去掉（两下之间隔一会儿，第一下已经标上了）。只用键盘也行
  await star(3).dblclick({ delay: 100 });
  await page.waitForTimeout(200);
  await expect(on).toHaveCount(3);
  await star(1).focus();
  await page.keyboard.press('Space');
  await expect(on).toHaveCount(1);
  await page.keyboard.press('Space');
  await expect(on).toHaveCount(0);
  await star(3).click();

  await writeArticle(r, '乙', '乙的内容');
  await star(1).click();
  await writeArticle(r, '丙', '丙的内容');
  for (const [n, count] of [[3, 1], [2, 0], [1, 1], [0, 1]] as const) await expect(page.getByTestId(`nav-stars-${n}`)).toContainText(String(count));

  // 筛选：点一下只看它；按着 ⌘ / Ctrl 点是加上，两种都要
  await page.getByTestId('nav-stars-3').click();
  expect(await rowTitles(r)).toEqual(['甲']);
  await page.getByTestId('nav-stars-0').click({ modifiers: [MOD] });
  expect((await rowTitles(r)).sort()).toEqual(['丙', '甲']);
  expect(await lit()).toEqual(['3 颗星', '没有星']);
  // 列表上方列着这两样，可以一个个去掉
  const chip = page.getByTestId('filter-chips').locator('.chip');
  await expect(chip).toHaveCount(2);
  await chip.filter({ hasText: '没有星' }).getByTitle('取消').click();
  expect(await rowTitles(r)).toEqual(['甲']);
  // 正按星筛着的时候新建：新文章没有星，筛选去掉，看得见它
  await writeArticle(r, '丁', '丁的内容');
  await expect(on).toHaveCount(0);
  expect(await lit()).toEqual(['全部文章']);
  await expect(page.getByTestId('article-row')).toHaveCount(4);

  // 标星不算修改：保存过之后再标，没有多出一条修改记录
  await save(r);
  await star(2).click();
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await save(r);
  await expect(page.getByTestId('open-history')).not.toContainText('共');

  // 重开文件，各是几颗还是几颗
  await r.close();
  const again = await launch({ dir: r.dir });
  try {
    await openFile(again);
    await expect(again.page.getByTestId('article-row')).toHaveCount(4);
    for (const [title, stars] of [['甲', 3], ['乙', 1], ['丁', 2]] as const) {
      await expect(again.page.getByTestId('article-row').filter({ hasText: title }).getByRole('img', { name: `${stars} 颗星` })).toBeVisible();
    }
    await expect(again.page.getByTestId('article-row').filter({ hasText: '丙' }).locator('.stars')).toHaveCount(0);
  } finally {
    await again.cleanup();
  }
});

test('星的颜色：点亮的在浅色界面里是纯黑，深色界面里是纯白；鼠标停在后面的星上，亮着的不变，没亮的先深一点', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的内容');
  await page.getByTestId('meta-star-1').click();
  const colors = (selector: string): Promise<string[]> =>
    page.locator(selector).evaluateAll((stars) => stars.map((star) => getComputedStyle(star).color));

  for (const [colorScheme, full] of [['light', 'rgb(0, 0, 0)'], ['dark', 'rgb(255, 255, 255)']] as const) {
    await page.emulateMedia({ colorScheme });
    await page.getByTestId('title-input').hover();
    // 左侧栏的三颗、两颗、一颗，列表里的一颗
    expect(await colors('.stars > .star'), colorScheme).toEqual(Array(7).fill(full));
    const [first, second, third] = await colors('.meta-stars .star');
    expect(first, colorScheme).toBe(full);
    expect(second, colorScheme).not.toBe(full);
    expect([third, ...(await colors('.side-icon > .star'))], colorScheme).toEqual([second, second]); // 左侧栏“没有星”的那颗也一样
    await page.getByTestId('meta-star-3').hover();
    const hovered = await colors('.meta-stars .star');
    expect(hovered[0], colorScheme).toBe(full);
    expect(hovered[1], colorScheme).not.toBe(second);
    expect(hovered[2], colorScheme).toBe(hovered[1]);
  }
});

test('固有时间：默认等于创建时间，可单独修改；据此排序、分组、筛选', async () => {
  const { page } = r;
  const now = new Date();
  const thisYear = String(now.getFullYear());
  const thisMonthLabel = `${now.getFullYear()}年${now.getMonth() + 1}月`;

  await writeArticle(r, '今天写的', '今天');
  const inherent = page.getByTestId('meta-inherent');
  await expect(inherent).toContainText(`${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日`);
  await expect(inherent).not.toHaveClass(/changed/);

  await writeArticle(r, '补写的旧日记', '其实写的是去年三月的事');
  await inherent.click();
  await page.getByTestId('inherent-input').fill('2025-03-15T08:30');
  await expect(inherent).toContainText('2025年3月15日 周六 08:30');
  await expect(inherent).toHaveClass(/changed/);
  await page.keyboard.press('Escape');
  // 创建时间不受影响
  await expect(page.getByTestId('statusbar')).toContainText(`创建 ${thisYear}-`);

  await writeArticle(r, '更早的', '前年的事');
  await inherent.click();
  await page.getByTestId('inherent-input').fill('2024-12-31T23:59');
  await page.keyboard.press('Escape');

  // 默认按固有时间从新到旧，并按月分组
  expect(await rowTitles(r)).toEqual(['今天写的', '补写的旧日记', '更早的']);
  await expect(page.locator('.list-group')).toHaveText([new RegExp(thisMonthLabel), /2025年3月/, /2024年12月/]);
  await page.getByTestId('sort-dir').click();
  expect(await rowTitles(r)).toEqual(['更早的', '补写的旧日记', '今天写的']);
  // 按创建时间排序：与固有时间无关
  await page.getByTestId('sort-key').selectOption('created');
  expect(await rowTitles(r)).toEqual(['今天写的', '补写的旧日记', '更早的']);
  await page.getByTestId('sort-key').selectOption('inherent');
  await page.getByTestId('sort-dir').click();

  // 侧边栏的年、月
  await page.getByTestId('nav-year-2025').click();
  expect(await rowTitles(r)).toEqual(['补写的旧日记']);
  await expect(page.getByTestId('filter-chips')).toContainText('2025年');
  await page.locator('.side-year', { hasText: '2024年' }).locator('.side-twisty').click();
  await page.getByTestId('nav-month-2024-12').click();
  expect(await rowTitles(r)).toEqual(['更早的']);
  await page.getByTestId('nav-month-2024-12').click(); // 再点一次取消
  await expect(page.getByTestId('article-row')).toHaveCount(3);

  // 自定义范围
  await page.getByTestId('time-range').click();
  await page.getByTestId('range-from').fill('2024-12-01');
  await page.getByTestId('range-to').fill('2025-03-15');
  await page.getByTestId('time-range-ok').click();
  expect(await rowTitles(r)).toEqual(['补写的旧日记', '更早的']);
  await page.getByRole('button', { name: '全部清除' }).click();

  // 恢复为创建时间
  await page.getByTestId('article-row').filter({ hasText: '补写的旧日记' }).click();
  await inherent.click();
  await page.getByTestId('inherent-reset').click();
  await page.keyboard.press('Escape');
  await expect(inherent).not.toHaveClass(/changed/);
  await expect(page.getByTestId('nav-year-2025')).toHaveCount(0);

  // 修改固有时间不算修改内容：保存后“修改时间”仍是首次保存的那一次
  await save(r);
  await inherent.click();
  await page.getByTestId('inherent-input').fill('2025-06-01T10:00');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await save(r);
  await expect(page.getByTestId('open-history')).not.toContainText('共');
});

test('不退出程序就换了时区：新文章的固有时间是当地现在的时间，原有文章的不变', async () => {
  const { app, page } = r;
  const cdp = await page.context().newCDPSession(page);
  /**
   * 假装系统换了时区：界面马上跟上，主进程的 Date 还停在原来的时区（真换的时候就是这样，见 src/main/timeZone.ts）。
   * TZ 由主进程里的另一个线程来改：整个进程的都变了，可只有那个线程的 Date 知道。
   */
  const travelTo = async (zone: string): Promise<void> => {
    await app.evaluate(async (_electron, tz) => {
      const threads = process.getBuiltinModule('node:worker_threads');
      const worker = new threads.Worker(`process.env.TZ = ${JSON.stringify(tz)}`, { eval: true, env: threads.SHARE_ENV });
      await new Promise((resolve, reject) => worker.once('exit', resolve).once('error', reject));
    }, zone);
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: zone });
  };
  const inherent = page.getByTestId('meta-inherent');
  /** 界面按现在的时区显示的创建时间，写成固有时间那一栏的样子。 */
  const created = async (): Promise<RegExp> => {
    const [, y, m, d, time] = /创建 (\d+)-(\d+)-(\d+) (\d+:\d+)/.exec((await page.getByTestId('statusbar').textContent())!)!;
    return new RegExp(`^${y}年${Number(m)}月${Number(d)}日 周. ${time}$`);
  };

  await writeArticle(r, '出发之前', '还在家里');
  const atHome = (await inherent.textContent())!;

  // 这两个地方差 25 个小时，任何时候都不在同一天
  const seen: string[] = [];
  for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    await travelTo(zone);
    await writeArticle(r, `到了 ${zone}`, '刚到');
    await expect(inherent).toHaveText(await created());
    await expect(inherent).not.toHaveClass(/changed/);
    seen.push((await inherent.textContent())!.split(' ')[0]!);
  }
  expect(seen[0]).not.toBe(seen[1]);

  await page.getByTestId('article-row').filter({ hasText: '出发之前' }).click();
  await expect(page.getByTestId('title-input')).toHaveValue('出发之前');
  await expect(inherent).toHaveText(atHome);
});

test('筛选条件可以叠加：类别 + 标签 + 星 + 时间', async () => {
  const { page } = r;
  await writeArticle(r, '日记·学校', 'a');
  await addTag(r, '学校');
  await writeArticle(r, '日记·工作', 'b');
  await addTag(r, '工作');
  await page.getByTestId('meta-star-2').click();
  await page.getByTestId('add-category').click();
  await answerPrompt(r, '随感');
  await writeArticle(r, '随感·学校', 'c');
  await page.getByTestId('meta-category').selectOption({ label: '随感' });
  await page.getByTestId('meta-star-2').click();
  await addTag(r, '学校');
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2020-01-01T00:00');
  await page.keyboard.press('Escape');

  await page.getByTestId('nav-stars-2').click();
  expect((await rowTitles(r)).sort()).toEqual(['日记·工作', '随感·学校']);
  await page.getByTestId('nav-tag-学校').click();
  expect(await rowTitles(r)).toEqual(['随感·学校']);
  await page.getByTestId('nav-stars-2').click();
  expect((await rowTitles(r)).sort()).toEqual(['日记·学校', '随感·学校']);
  await page.getByTestId('nav-category-随感').click();
  expect(await rowTitles(r)).toEqual(['随感·学校']);
  await page.getByTestId('nav-year-2020').click();
  expect(await rowTitles(r)).toEqual(['随感·学校']);
  await page.getByTestId('nav-category-日记').click();
  await expect(page.getByTestId('article-row')).toHaveCount(0);
  await expect(page.locator('.list-empty')).toContainText('没有符合条件的文章');
});

/** 写一篇，固有时间定在 when。 */
async function writeDated(title: string, when: string): Promise<void> {
  const { page } = r;
  await writeArticle(r, title, title);
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill(when);
  await page.keyboard.press('Escape');
}

/** 左侧栏里亮着的各项，从上到下。几颗星那几项、“固有时间”旁边的日历图标上没有字，写它们的说明。 */
async function lit(): Promise<string[]> {
  const on = r.page.getByTestId('sidebar').locator('.side-item.active .side-label:not(:empty), .side-item.active .stars, .icon-btn.on');
  return on.evaluateAll((els) => els.map((el) => el.textContent || (el.getAttribute('aria-label') ?? el.getAttribute('title')!)));
}

test('左侧栏亮着的就是正在用的条件：“全部文章”只在什么条件都没有时亮；点它、点“全部清除”，条件一个不留', async () => {
  const { page } = r;
  await writeDated('日记·旧', '2025-03-15T08:30');
  await writeDated('日记·新', '2026-06-01T10:00');
  await addTag(r, '学校');
  await page.getByTestId('add-category').click();
  await answerPrompt(r, '随感');
  await writeDated('随感·新', '2026-07-01T10:00');
  await page.getByTestId('meta-category').selectOption({ label: '随感' });
  const all = ['随感·新', '日记·新', '日记·旧'];
  const chips = page.getByTestId('filter-chips');
  const search = page.getByTestId('search-input');
  expect(await lit()).toEqual(['全部文章']);

  // 只选了时间，亮的就只是时间；类别、标签照旧可以叠上去，再点一下只取消那一个
  await page.getByTestId('nav-year-2026').click();
  expect(await lit()).toEqual(['2026年']);
  expect(await rowTitles(r)).toEqual(['随感·新', '日记·新']);
  await page.getByTestId('nav-category-日记').click();
  await page.getByTestId('nav-tag-学校').click();
  expect(await lit()).toEqual(['日记', '学校', '2026年']);
  expect(await rowTitles(r)).toEqual(['日记·新']);
  await page.getByTestId('nav-tag-学校').click();
  await page.getByTestId('nav-category-日记').click();
  expect(await lit()).toEqual(['2026年']);

  // 搜索也算条件。点“全部文章”，列出来的就真的是全部
  await search.fill('日记');
  await expect.poll(() => rowTitles(r)).toEqual(['日记·新']);
  await page.getByTestId('nav-all').click();
  expect(await lit()).toEqual(['全部文章']);
  expect(await rowTitles(r)).toEqual(all);
  await expect(search).toHaveValue('');
  await expect(chips).toHaveCount(0);
  await search.fill('日记');
  expect(await lit()).toEqual([]);

  // “全部清除”连类别一起清；只选了一个类别时也有它
  await page.getByTestId('nav-category-日记').click();
  await page.getByTestId('nav-year-2025').click();
  await expect.poll(() => rowTitles(r)).toEqual(['日记·旧']);
  await chips.getByRole('button', { name: '全部清除' }).click();
  expect(await lit()).toEqual(['全部文章']);
  expect(await rowTitles(r)).toEqual(all);
  await page.getByTestId('nav-category-日记').click();
  await chips.getByRole('button', { name: '全部清除' }).click();
  expect(await lit()).toEqual(['全部文章']);
});

test('时间条件在左侧栏总有一处亮着：月份收起来了是它的年份，没有哪一行能代表它时是日历图标', async () => {
  const { page } = r;
  const customRange = '自定义时间范围…';
  const twisty = page.locator('.side-year', { hasText: '2025年' }).locator('.side-twisty');
  await writeDated('六月', '2025-06-01T10:00');
  await writeDated('三月', '2025-03-15T08:30');
  await twisty.click();
  await page.getByTestId('nav-month-2025-03').click();
  expect(await lit()).toEqual(['3月']);
  await twisty.click();
  expect(await lit()).toEqual(['2025年']);
  await twisty.click();
  expect(await lit()).toEqual(['3月']);
  // 亮着的再点一下就取消：年份是替月份亮着的，也一样
  await twisty.click();
  await page.getByTestId('nav-year-2025').click();
  expect(await lit()).toEqual(['全部文章']);
  expect(await rowTitles(r)).toEqual(['六月', '三月']);

  await page.getByTestId('time-range').click();
  await page.getByTestId('range-to').fill('2025-04-30');
  await page.getByTestId('time-range-ok').click();
  expect(await lit()).toEqual([customRange]);
  expect(await rowTitles(r)).toEqual(['三月']);

  // 选着的那个月、那一年一篇都没有了：那一行不在了，条件还在
  await twisty.click();
  await page.getByTestId('nav-month-2025-03').click();
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2024-01-01T10:00');
  await page.keyboard.press('Escape');
  await expect(page.locator('.list-empty')).toHaveText('没有符合条件的文章。');
  expect(await lit()).toEqual(['2025年']);
  await page.getByTestId('nav-year-2024').click();
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2023-01-01T10:00');
  await page.keyboard.press('Escape');
  await expect(page.locator('.list-empty')).toHaveText('没有符合条件的文章。');
  expect(await lit()).toEqual([customRange]);
});

test('回收站总是整个摆出来：标签、星、时间不带进去；在里面选一个就到外面来，没选成就还在里面。里面的文章只看得到有几颗星，改不了', async () => {
  const { page } = r;
  await writeDated('留下的', '2025-03-15T08:30');
  await addTag(r, '学校');
  await page.getByTestId('meta-star-1').click();
  await writeDated('删掉的', '2026-06-01T10:00');
  await page.getByTestId('meta-star-3').click();
  await sendCommand(r, 'trashArticle');
  await expect(page.getByTestId('nav-trash')).toContainText('1');
  // 回收站里的不算在篇数里
  await expect(page.getByTestId('nav-stars-3')).toContainText('0');

  await page.getByTestId('nav-tag-学校').click();
  await page.getByTestId('nav-stars-1').click();
  await page.getByTestId('nav-year-2025').click();
  await page.getByTestId('nav-trash').click();
  expect(await lit()).toEqual(['回收站']);
  expect(await rowTitles(r)).toEqual(['删掉的']);
  await expect(page.getByTestId('filter-chips')).toHaveCount(0);
  await page.getByTestId('article-row').click();
  await expect(page.getByTestId('meta-stars').getByRole('img', { name: '3 颗星' })).toBeVisible();
  await expect(page.getByTestId('meta-stars').locator('button')).toHaveCount(0);

  // 在回收站里搜索：没有找到不等于是空的，照样可以清空；“全部清除”之后还在回收站里
  await page.getByTestId('search-input').fill('留下');
  await expect(page.locator('.list-empty')).toHaveText('没有找到匹配的文章。');
  await expect(page.getByTestId('empty-trash')).toBeEnabled();
  await page.getByRole('button', { name: '全部清除' }).click();
  expect(await lit()).toEqual(['回收站']);
  expect(await rowTitles(r)).toEqual(['删掉的']);

  // 打开自定义范围又取消：哪儿也没去。按了“筛选”才出来
  await page.getByTestId('time-range').click();
  await page.getByRole('button', { name: '取消' }).click();
  expect(await lit()).toEqual(['回收站']);
  await page.getByTestId('time-range').click();
  await page.getByTestId('range-from').fill('2025-01-01');
  await page.getByTestId('time-range-ok').click();
  expect(await lit()).toEqual(['自定义时间范围…']);
  expect(await rowTitles(r)).toEqual(['留下的']);

  for (const pick of ['nav-tag-学校', 'nav-stars-1', 'nav-year-2025']) {
    await page.getByTestId('nav-trash').click();
    await page.getByTestId(pick).click();
    expect(await lit()).toHaveLength(1);
    expect(await rowTitles(r)).toEqual(['留下的']);
  }
});
