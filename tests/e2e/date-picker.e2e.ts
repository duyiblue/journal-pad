/**
 * 选日期、选时间时弹出来的框（src/renderer/src/datePicker.ts）在真实应用里：文章的日期、按时间筛选的“从 / 到”、
 * 聊天记录里的日期和时间，三处用的是同一个。样子和别的菜单一样，浏览器自带的那个直角的框怎么都不出来；
 * 用鼠标、用键盘选，翻到别的年月；只收起自己，不连累外面的浮层、对话框；窗口再小、纸面放得再大，都整个在窗口里。
 */

import { expect, test, type Locator, type Page } from '@playwright/test';
import { clickMenu, createFile, doc, launch, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const picker = (page: Page): Locator => page.getByTestId('date-picker');
/** 日历上选着的那一格（几点、几分各是哪一格，在后面）。 */
const chosen = (page: Page): Locator => picker(page).locator('.on');

/** 浏览器自带的那个框有没有打开。它是另外一个小窗口，页面上看不到，但输入框自己知道。 */
const nativeOpen = (input: Locator): Promise<boolean> => input.evaluate((el) => el.matches(':open'));

/** 打开一份新文件，写一篇标题是 title、日期是 2026 年 12 月 5 日 18:40 的文章，留着日期的菜单不收起。 */
async function openEntryDate(language: 'zh' | 'en' = 'zh', title = '日期'): Promise<Page> {
  r = await launch({ language });
  await createFile(r);
  await writeArticle(r, title, '正文');
  await r.page.getByTestId('meta-inherent').click();
  await r.page.getByTestId('inherent-input').fill('2026-12-05T18:40');
  return r.page;
}

/** 改窗口的大小（连标题栏）。 */
async function setWindowSize(width: number, height: number): Promise<void> {
  const before = await r.page.evaluate(() => innerHeight);
  await r.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setSize(w!, h!), [width, height]);
  await expect.poll(() => r.page.evaluate(() => innerWidth)).toBe(width);
  if (height < before) await expect.poll(() => r.page.evaluate(() => innerHeight)).toBeLessThan(height);
}

test('文章的日期：点图标弹出日历，样子和菜单一样；选日子、选几点几分，翻到别的年月；自己打字，日历跟着翻', async () => {
  const page = await openEntryDate();
  const input = page.getByTestId('inherent-input');
  const pill = page.getByTestId('meta-inherent');
  await page.getByTestId('inherent-input-open').click();
  await expect(picker(page)).toBeVisible();
  expect(await nativeOpen(input)).toBe(false);
  await expect(input).toBeFocused();
  await expect(page.getByTestId('date-title')).toHaveText('2026年12月');
  await expect(picker(page).locator('.date-grid > .date-label')).toHaveText(['周一', '周二', '周三', '周四', '周五', '周六', '周日']);
  await expect(chosen(page)).toHaveText(['5', '18', '40']);

  /** 菜单的样子：圆角、边框、底色、阴影。 */
  const look = (menu: Locator): Promise<string[]> =>
    menu.evaluate((el) => {
      const { borderRadius, border, backgroundColor, boxShadow } = getComputedStyle(el);
      return [borderRadius, border, backgroundColor, boxShadow];
    });
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await look(picker(page))).toEqual(await look(page.getByTestId('inherent-menu')));
    expect((await look(picker(page)))[0]).not.toBe('0px');
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // 选了哪天，几点几分不变，框留着接着选；头尾别的月份的日子也能选，日历翻过去
  await page.getByTestId('date-2026-12-24').click();
  await expect(pill).toContainText('2026年12月24日 周四 18:40');
  await page.getByTestId('hour-07').click();
  await page.getByTestId('minute-05').click();
  await expect(pill).toContainText('2026年12月24日 周四 07:05');
  await expect(chosen(page)).toHaveText(['24', '07', '05']);
  await page.getByTestId('date-2027-01-02').click();
  await expect(page.getByTestId('date-title')).toHaveText('2027年1月');
  await expect(pill).toContainText('2027年1月2日 周六 07:05');

  // 翻页只是看看，不改日期；点标题换成选月份，再点换成选年份
  await page.getByTestId('date-previous').click();
  await page.getByTestId('date-previous').click();
  await expect(page.getByTestId('date-title')).toHaveText('2026年11月');
  await page.getByTestId('date-next').click();
  await expect(page.getByTestId('date-title')).toHaveText('2026年12月');
  await page.getByTestId('date-title').click();
  await expect(page.getByTestId('date-title')).toHaveText('2026年');
  await page.getByTestId('date-title').click();
  await expect(page.getByTestId('date-title')).toHaveText('2017年 至 2028年');
  await page.getByTestId('date-previous').click();
  await page.getByTestId('date-2008').click();
  await page.getByTestId('date-2008-02').click();
  await expect(page.getByTestId('date-title')).toHaveText('2008年2月');
  await expect(pill).toContainText('2027年1月2日 周六 07:05');
  await page.getByTestId('date-2008-02-29').click();
  await expect(pill).toContainText('2008年2月29日 周五 07:05');

  // 自己在输入框里打字（光标在“年”上），日历翻到那个月；“今天”只换日子
  await page.keyboard.type('2019');
  await expect(input).toHaveValue(''); // 2019 年没有 2 月 29 日：没有填对，先不算数
  await expect(chosen(page)).toHaveCount(0);
  await page.keyboard.press('Tab'); // 年份打满四位，光标自己到了“月”上；再到“日”
  await page.keyboard.type('14');
  await expect(page.getByTestId('date-title')).toHaveText('2019年2月');
  await expect(chosen(page)).toHaveText(['14', '07', '05']);
  await page.getByTestId('date-today').click();
  await expect(pill).toContainText(' 07:05');
  await expect(picker(page).locator('.today')).toHaveClass(/on/);
  await expect(page.getByTestId('date-clear')).toHaveCount(0); // 文章一定有日期
});

test('键盘：空格、F4、⌥↓ 打开的也是这个框；方向键、翻页键选日子；回车、Esc、点菜单上别的地方只收起它；焦点去了别处它也收起', async () => {
  const page = await openEntryDate();
  const input = page.getByTestId('inherent-input');
  const menu = page.getByTestId('inherent-menu');
  await input.focus();
  for (const key of ['Space', 'F4', 'Alt+ArrowDown']) {
    await page.keyboard.press(key);
    await expect(picker(page)).toBeVisible();
    expect(await nativeOpen(input), key).toBe(false);
    await page.keyboard.press(key); // 再按一次收起
    await expect(picker(page)).toHaveCount(0);
    expect(await nativeOpen(input), key).toBe(false);
  }

  await page.keyboard.press('Space');
  for (const [key, day] of [
    ['ArrowLeft', '2026-12-04'],
    ['ArrowUp', '2026-11-27'],
    ['ArrowRight', '2026-11-28'],
    ['ArrowDown', '2026-12-05'],
    ['PageDown', '2027-01-05'],
    ['Shift+PageUp', '2026-01-05'],
    ['PageUp', '2025-12-05'],
  ] as const) {
    await page.keyboard.press(key);
    await expect(input, key).toHaveValue(`${day}T18:40`);
  }
  await expect(page.getByTestId('date-title')).toHaveText('2025年12月');

  await page.keyboard.press('Enter');
  await expect(picker(page)).toHaveCount(0);
  await expect(menu).toBeVisible();
  await page.getByTestId('inherent-input-open').click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await expect(menu).toBeVisible();
  await page.getByTestId('inherent-input-open').click();
  await menu.locator('.menu-title').click();
  await expect(picker(page)).toHaveCount(0);
  await expect(menu).toBeVisible();

  // 焦点去了别处也收起：一路按 Tab 走出输入框；开着的时候从菜单栏打开对话框，框不能盖在对话框上面
  await page.getByTestId('inherent-input-open').click();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Tab'); // 年、月、日、时、分
  await expect(menu.getByRole('button', { name: '现在' })).toBeFocused();
  await expect(picker(page)).toHaveCount(0);
  await page.getByTestId('inherent-input-open').click();
  await sendCommand(r, 'showStats');
  await expect(page.getByTestId('dlg-stats')).toBeVisible();
  await expect(picker(page)).toHaveCount(0);
  await page.getByTestId('dlg-stats').getByTitle('关闭').click();
  await expect(page.getByTestId('dlg-stats')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId('meta-inherent')).toContainText('2025年12月5日 周五 18:40');
});

test('按时间筛选：选好一天就收起；能清除；Esc 只收起日历，填好的还在；双击一天，第二下不会点到底下的“取消”', async () => {
  const page = await openEntryDate();
  await page.keyboard.press('Escape');
  await page.getByTestId('time-range').click();
  const dialog = page.getByTestId('dlg-time-range');
  const [from, to] = [page.getByTestId('range-from'), page.getByTestId('range-to')];
  await dialog.getByText('从', { exact: true }).click(); // 点名字，焦点到它的输入框
  await expect(from).toBeFocused();
  await from.fill('2026-12-20');
  await page.getByTestId('range-from-open').click();
  await page.getByTestId('date-2026-12-01').click();
  await expect(from).toHaveValue('2026-12-01');
  await expect(picker(page)).toHaveCount(0);

  await to.fill('2026-12-31');
  await page.getByTestId('range-to-open').click();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(to).toHaveValue('2026-12-31');

  // 窗口最小的时候，日历在输入框旁边，正好盖着“取消”：双击压在它上面的那一天
  await setWindowSize(900, 560);
  await page.getByTestId('range-from-open').click();
  const cancel = (await dialog.getByRole('button', { name: '取消' }).boundingBox())!;
  const target = { x: cancel.x + cancel.width / 2, y: cancel.y + cancel.height / 2 };
  const day = await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).map((el) => el.getAttribute('data-testid')).find((id) => id?.startsWith('date-2026')), target);
  expect(day).toBeTruthy();
  await page.mouse.dblclick(target.x, target.y);
  await expect(picker(page)).toHaveCount(0);
  await expect(from).toHaveValue(day!.slice('date-'.length));
  await expect(dialog).toBeVisible();

  await page.getByTestId('range-from-open').click();
  await page.getByTestId('date-clear').click();
  await expect(from).toHaveValue('');
  await expect(picker(page)).toHaveCount(0);
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toHaveCount(0);
});

test('聊天记录：时间也从框里选；点右键不出正文的菜单；换一篇、删掉这段聊天记录，框都不会留在屏幕上', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '另一篇', '');
  await writeArticle(r, '聊天', '开头');
  await page.getByTestId('tb-chat').click();
  await page.getByTestId('chat-insert').click();
  await page.keyboard.type('小林');
  await page.keyboard.press('Enter');
  await page.keyboard.type('到了吗');
  const label = doc(r).locator('.jp-chat-time > span');
  const open = async (which: 'date' | 'time'): Promise<void> => {
    await sendCommand(r, 'chat:editTime');
    await expect(page.getByTestId('chat-time')).toBeFocused();
    await page.getByTestId(`chat-${which}-open`).click();
    await expect(picker(page)).toBeVisible();
    expect(await nativeOpen(page.getByTestId(`chat-${which}`))).toBe(false);
  };

  // 时间还空着：先点几点，是整点；再点几分
  await open('time');
  await expect(chosen(page)).toHaveCount(0);
  await expect(page.getByTestId('date-title')).toHaveCount(0);
  const menus = (await r.menus()).length;
  await page.getByTestId('hour-18').click({ button: 'right' });
  expect((await r.menus()).length).toBe(menus);
  await page.getByTestId('hour-18').click();
  await expect(page.getByTestId('chat-time')).toHaveValue('18:00');
  await page.getByTestId('minute-35').click();
  await expect(chosen(page)).toHaveText(['18', '35']);
  await page.keyboard.press('Enter'); // 收起框
  await expect(picker(page)).toHaveCount(0);
  await page.keyboard.press('Enter'); // 改完了
  await expect(label).toContainText(' 18:35');
  await expect(doc(r)).toBeFocused();

  // 选几下，合起来是一步撤销
  await sendCommand(r, 'undo');
  await expect(label).toHaveCount(0);
  await sendCommand(r, 'redo');
  await expect(label).toContainText(' 18:35');

  await message().click();
  await open('date');
  await page.getByTestId('article-row').filter({ hasText: '另一篇' }).click();
  await expect(page.getByTestId('title-input')).toHaveValue('另一篇');
  await expect(picker(page)).toHaveCount(0);
  await page.getByTestId('article-row').filter({ hasText: '聊天' }).click();
  await expect(page.getByTestId('title-input')).toHaveValue('聊天');

  await message().click();
  await open('date');
  await sendCommand(r, 'chat:deleteChat'); // 整段聊天记录没了，输入框也没了
  await expect(doc(r).locator('.jp-chat')).toHaveCount(0);
  await expect(picker(page)).toHaveCount(0);
  await doc(r).locator('p').last().click();
  await page.keyboard.type('接着写');
  await page.keyboard.press('Enter');
  await expect(doc(r)).toContainText('接着写');

  function message(): Locator {
    return doc(r).locator('.jp-bubble').first();
  }
});

/** 框在窗口里的位置、大小，以及它有没有盖住自己的输入框。 */
async function placeOf(page: Page, testId: string): Promise<{ size: [number, number]; inside: boolean; covers: boolean }> {
  return page.evaluate((id) => {
    const pop = document.querySelector('[data-testid="date-picker"]')!.getBoundingClientRect();
    const input = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    return {
      size: [Math.round(pop.width), Math.round(pop.height)] as [number, number],
      inside: pop.left >= 0 && pop.top >= 0 && pop.right <= innerWidth && pop.bottom <= innerHeight,
      covers: pop.left < input.right && pop.right > input.left && pop.top < input.bottom && pop.bottom > input.top,
    };
  }, testId);
}

for (const [width, height] of [
  [1280, 820],
  [900, 560],
] as const) {
  test(`窗口 ${width}×${height}：纸面不管放多大、缩多小，三处的框都整个在窗口里，不盖住输入框，自己保持原大小`, async () => {
    const page = await openEntryDate();
    await page.keyboard.press('Escape');
    await setWindowSize(width, height);
    await doc(r).locator('p').last().click();
    await page.getByTestId('tb-chat').click();
    await page.getByTestId('chat-insert').click();
    await page.keyboard.type('小林');

    const sizes = new Map<string, Set<string>>();
    const check = async (testId: string): Promise<void> => {
      await page.getByTestId(`${testId}-open`).click();
      const at = await placeOf(page, testId);
      expect({ testId, inside: at.inside, covers: at.covers }).toEqual({ testId, inside: true, covers: false });
      sizes.set(testId, (sizes.get(testId) ?? new Set()).add(at.size.join('×')));
      await page.keyboard.press('Escape');
      await expect(picker(page)).toHaveCount(0);
    };
    for (const [button, times] of [['zoom-in', 0], ['zoom-in', 9], ['zoom-out', 14]] as const) {
      for (let i = 0; i < times; i++) await page.getByTestId(button).click();
      await page.getByTestId('meta-inherent').scrollIntoViewIfNeeded();
      await page.getByTestId('meta-inherent').click();
      await check('inherent-input');
      await page.keyboard.press('Escape');
      await doc(r).locator('.jp-bubble').first().click();
      await sendCommand(r, 'chat:editTime');
      await expect(page.getByTestId('chat-time')).toBeFocused();
      await check('chat-date');
      await check('chat-time');
      await page.keyboard.press('Escape');
    }
    await page.getByTestId('time-range').click();
    await check('range-from');
    await check('range-to');
    for (const [testId, seen] of sizes) expect([...seen], testId).toHaveLength(1);
  });
}

test('英文界面：月份、星期、按钮都是英文，一星期从周日排起；框开着时换语言，上面的字马上跟着换', async () => {
  const page = await openEntryDate('en', 'Dates');
  await page.getByTestId('inherent-input-open').hover();
  await expect(page.getByTestId('inherent-input-open')).toHaveAttribute('title', 'Choose a date and time');
  await page.getByTestId('inherent-input-open').click();
  await expect(page.getByTestId('date-title')).toHaveText('December 2026');
  await expect(picker(page).locator('.date-label')).toHaveText(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Hour', 'Min']);
  await expect(page.getByTestId('date-2026-12-05')).toHaveAttribute('aria-label', 'Sat, Dec 5, 2026');
  await expect(page.getByTestId('date-today')).toHaveText('Today');
  await page.getByTestId('date-title').click();
  await expect(picker(page).locator('.date-grid > .date-cell').first()).toHaveText('Jan');
  await clickMenu(r, 'View', 'Language (语言)', '中文');
  await expect(page.getByTestId('date-title')).toHaveText('2026年');
  await expect(picker(page).locator('.date-grid > .date-cell').first()).toHaveText('1月');
  await expect(page.getByTestId('date-today')).toHaveText('今天');
});
