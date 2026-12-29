import { expect, test, type Locator, type Page } from '@playwright/test';
import { COLUMN_LIMITS, EDITOR_MIN_WIDTH, WINDOW_MIN_WIDTH } from '../../src/shared/layout';
import { DEFAULT_PREFS } from '../../src/shared/types';
import { addTag, answerPrompt, clickMenu, createFile, doc, launch, MOD, writeArticle, type Running } from './helpers';

/**
 * 中栏、编辑区被拖到很窄时：放不下的东西换成紧凑的样子，而不是被裁掉一截，也不会跑到自己的框外面去。
 * 放不放得下取决于文字多长、字体多宽，所以这里的宽度都是当场量出来再去试的，不写死。
 */

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

/** 指针在竖直方向上放在哪一行都一样（分隔线从上到下都能抓）。 */
const Y = 400;
const LIST_MIN = COLUMN_LIMITS.list.min;

async function setWindowWidth(run: Running, width: number): Promise<void> {
  await run.app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setContentSize(w, win.getContentSize()[1]!);
  }, width);
  await expect.poll(() => run.page.evaluate(() => window.innerWidth)).toBe(width);
}

/**
 * 从现在起记下页面上报出来的错误，返回“到目前为止有哪些”。
 * 量宽度靠的是 ResizeObserver：要是量完改样子、改完又触发再量，浏览器会在这里报错。
 */
async function watchErrors(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __seenErrors: string[] }).__seenErrors = seen;
    window.addEventListener('error', (e) => seen.push(e.message));
  });
  return () => page.evaluate(() => (window as unknown as { __seenErrors: string[] }).__seenErrors);
}

/** 纸面的显示比例能调到的各档（和 renderer/src/actions.ts 的 ZOOM_STEPS 一样）。 */
const ZOOMS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];

/** 把纸面的显示比例调到 percent：一下一下按状态栏上的 − / +。 */
async function setZoom(page: Page, percent: number): Promise<void> {
  const value = page.getByTestId('zoom-value');
  for (let i = 0; i < 2 * ZOOMS.length; i++) {
    const now = parseInt((await value.textContent()) ?? '', 10);
    if (now === percent) return;
    await page.getByTestId(now < percent ? 'zoom-in' : 'zoom-out').click();
    await expect(value).not.toHaveText(`${now}%`);
  }
  throw new Error(`cannot reach zoom ${percent}%`);
}

const listWidth = (page: Page): Promise<number> =>
  page.evaluate(() => document.querySelector('[data-testid="list-pane"]')!.getBoundingClientRect().width);

/** 拖右边那条分隔线，把中栏变成 width 这么宽。 */
async function setListWidth(page: Page, width: number): Promise<void> {
  const at = await page.evaluate(() => {
    const rect = (id: string): DOMRect => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    return { line: rect('splitter-list').left, left: rect('list-pane').left };
  });
  await page.mouse.move(at.line, Y);
  await page.mouse.down();
  await page.mouse.move(at.left + width, Y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => listWidth(page)).toBe(width);
}

/** 列表上方那一块里，伸到中栏外面去（也就是被裁掉了一截）的控件。应该一个都没有。 */
async function clippedInHead(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const pane = document.querySelector('[data-testid="list-pane"]')!.getBoundingClientRect();
    const out: string[] = [];
    for (const el of document.querySelectorAll('.list-head .search-box, .list-head input, .list-head select, .list-head button, .list-head .chip')) {
      const box = el.getBoundingClientRect();
      if (box.width === 0) continue;
      if (box.left < pane.left - 0.5 || box.right > pane.right + 0.5) out.push(`${el.tagName}.${el.className} ${box.left}..${box.right}`);
    }
    return out;
  });
}

/** “新建文章”（回收站里是“清空回收站”）那个按钮现在的样子。 */
async function toolButton(page: Page, id: 'new-article' | 'empty-trash'): Promise<{ width: number; height: number; label: boolean; icon: boolean }> {
  return page.getByTestId(id).evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      width: box.width,
      height: box.height,
      label: el.querySelector('.btn-label')!.getBoundingClientRect().width > 0,
      icon: el.querySelector('svg')!.getBoundingClientRect().width > 0,
    };
  });
}

/**
 * 当场量：中栏至少要多宽，排序那一排才放得下完整的按钮（tools），搜索框里才放得下完整的提示（hint）。
 * 要在放得下的时候（中栏够宽）调用。提示的宽度用页面上一段同样字体的文字量——和程序里用画布量的不是同一个办法。
 */
async function roomNeeded(page: Page): Promise<{ tools: number; hint: number }> {
  return page.evaluate(() => {
    const pane = document.querySelector('[data-testid="list-pane"]')!.getBoundingClientRect().width;
    const tools = document.querySelector('[data-testid="list-tools"]')!;
    if (tools.hasAttribute('data-tight')) throw new Error('measure while the full button still fits');
    const gap = parseFloat(getComputedStyle(tools).columnGap);
    const items = [...tools.children];
    const natural = items.filter((c) => !c.classList.contains('spacer')).reduce((sum, c) => sum + c.getBoundingClientRect().width, 0);

    const input = document.querySelector('[data-testid="search-input"]') as HTMLInputElement;
    const style = getComputedStyle(input);
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
    probe.style.font = style.font;
    probe.textContent = input.placeholder;
    document.body.appendChild(probe);
    const text = probe.getBoundingClientRect().width;
    probe.remove();
    const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return {
      tools: natural + gap * (items.length - 1) + (pane - tools.clientWidth),
      hint: text + (pane - room),
    };
  });
}

/**
 * 输入框里的提示是不是显示不全（默认看现在显示的那一句）。
 * 办法：把这句话当成输入的内容放进去，看框里装不装得下，看完就拿掉——和程序里量的办法、上面估宽度的办法都不一样。
 */
async function hintClipped(input: Locator, text?: string): Promise<boolean> {
  return input.evaluate((el, words) => {
    const field = el as HTMLInputElement;
    const typed = field.value;
    field.value = words ?? field.placeholder;
    const clipped = field.scrollWidth > field.clientWidth;
    field.value = typed;
    return clipped;
  }, text);
}

const TEXT = {
  zh: { category: '日记', searchLong: '搜索所有文章（精确匹配）', searchShort: '搜索所有文章', newArticle: '新建文章', emptyTrash: '清空回收站', findLong: '在本文中查找', findShort: '查找', newCategory: '新建类别…' },
  en: { category: 'Diary', searchLong: 'Search all entries', searchShort: 'Search', newArticle: 'New Entry', emptyTrash: 'Empty Trash', findLong: 'Find in this entry', findShort: 'Find', newCategory: 'New Category…' },
} as const;

for (const language of ['zh', 'en'] as const) {
  const text = TEXT[language];

  test(`中栏拖窄（${language}）：“新建文章”放不下就只剩加号，搜索框里的提示换成短的；什么都不会被裁掉，拖宽了又变回完整的`, async () => {
    r = await launch({ language });
    await createFile(r);
    const { page } = r;
    await writeArticle(r, '第一篇', '正文', text.category);
    const errors = await watchErrors(page);
    const search = page.getByTestId('search-input');
    const button = page.getByTestId('new-article');

    // 默认宽度：都是完整的
    expect(await listWidth(page)).toBe(DEFAULT_PREFS.listWidth);
    const full = await toolButton(page, 'new-article');
    expect(full.label).toBe(true);
    await expect(button).toHaveText(text.newArticle);
    await expect(search).toHaveAttribute('placeholder', text.searchLong);
    const need = await roomNeeded(page);
    // 这个测试要有意义，“放得下”和“放不下”的分界得落在中栏能拖到的范围里
    expect(need.tools).toBeGreaterThan(LIST_MIN + 3);
    expect(need.hint).toBeGreaterThan(LIST_MIN + 3);
    expect(Math.max(need.tools, need.hint)).toBeLessThan(DEFAULT_PREFS.listWidth - 3);

    // 排序那一排：刚好还放得下时是完整的按钮；差一点放不下，就只剩图标——一个和旁边一样大的方形按钮
    await setListWidth(page, Math.ceil(need.tools) + 3);
    expect((await toolButton(page, 'new-article')).label).toBe(true);
    expect(await clippedInHead(page)).toEqual([]);
    await setListWidth(page, Math.floor(need.tools) - 3);
    let now = await toolButton(page, 'new-article');
    expect(now).toEqual({ width: 26, height: 26, label: false, icon: true });
    expect(await clippedInHead(page)).toEqual([]);
    // 只剩图标也还叫这个名字（读屏、悬停提示）
    await expect(button).toHaveAccessibleName(text.newArticle);
    await expect(button).toHaveAttribute('title', text.newArticle);

    // 搜索框里的提示：刚好还放得下时是完整的那一句；差一点放不下（完整的那句会显示不全），换成短的
    await setListWidth(page, Math.ceil(need.hint) + 3);
    await expect(search).toHaveAttribute('placeholder', text.searchLong);
    expect(await hintClipped(search)).toBe(false);
    await setListWidth(page, Math.floor(need.hint) - 3);
    await expect(search).toHaveAttribute('placeholder', text.searchShort);
    expect(await hintClipped(search, text.searchLong)).toBe(true);
    expect(await hintClipped(search)).toBe(false);

    // 从最窄一点点拖回默认宽度：一路上没有哪个控件被裁掉，搜索框里的提示也都显示得全
    for (let width = LIST_MIN; width <= DEFAULT_PREFS.listWidth; width += 7) {
      await setListWidth(page, width);
      expect(await clippedInHead(page)).toEqual([]);
      expect(await hintClipped(search), `${width}`).toBe(false);
    }

    // 最窄的时候：方形的加号、短的提示（它放得下）；按一下照样新建
    await setListWidth(page, LIST_MIN);
    now = await toolButton(page, 'new-article');
    expect(now).toEqual({ width: 26, height: 26, label: false, icon: true });
    await expect(search).toHaveAttribute('placeholder', text.searchShort);
    expect(await hintClipped(search)).toBe(false);
    await button.click();
    await expect(page.getByTestId('title-input')).toBeFocused();
    await expect(page.getByTestId('article-row')).toHaveCount(2);

    // 回收站里的“清空回收站”也一样：放不下就只剩图标
    await page.getByTestId('nav-trash').click();
    expect(await toolButton(page, 'empty-trash')).toEqual({ width: 26, height: 26, label: false, icon: true });
    await expect(page.getByTestId('empty-trash')).toHaveAccessibleName(text.emptyTrash);
    expect(await clippedInHead(page)).toEqual([]);
    await setListWidth(page, DEFAULT_PREFS.listWidth);
    expect(await toolButton(page, 'empty-trash')).toMatchObject({ label: true, icon: false });
    await expect(page.getByTestId('empty-trash')).toHaveText(text.emptyTrash);

    // “清空回收站”比“新建文章”短一点：取一个前者放得下、后者差一点放不下的宽度，
    // 从回收站回到全部文章——宽度没变，按钮换了，要重新量
    await setListWidth(page, Math.floor(need.tools) - 3);
    expect(await clippedInHead(page)).toEqual([]);
    await page.getByTestId('nav-all').click();
    expect((await toolButton(page, 'new-article')).label).toBe(false);
    expect(await clippedInHead(page)).toEqual([]);

    // 拖回默认宽度：又是完整的，和一开始一模一样
    await setListWidth(page, DEFAULT_PREFS.listWidth);
    expect(await toolButton(page, 'new-article')).toEqual(full);
    await expect(search).toHaveAttribute('placeholder', text.searchLong);
    expect(await errors()).toEqual([]);
  });
}

test('换了界面语言，文字长短变了：放不放得下重新量', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '第一篇', '正文');
  const zh = await roomNeeded(page);
  await clickMenu(r, '视图', '语言（Language）', 'English');
  await expect(page.getByTestId('new-article')).toHaveText(TEXT.en.newArticle);
  const en = await roomNeeded(page);
  // 英文的“New Entry”那一排比中文的宽：取一个中文放得下、英文放不下的宽度
  expect(en.tools - zh.tools).toBeGreaterThan(8);
  await setListWidth(page, Math.round((zh.tools + en.tools) / 2));
  expect((await toolButton(page, 'new-article')).label).toBe(false);
  expect(await clippedInHead(page)).toEqual([]);

  await clickMenu(r, 'View', 'Language (语言)', '中文');
  await expect(page.getByTestId('new-article')).toHaveText(TEXT.zh.newArticle);
  expect((await toolButton(page, 'new-article')).label).toBe(true);
  expect(await clippedInHead(page)).toEqual([]);

  await clickMenu(r, '视图', '语言（Language）', 'English');
  await expect(page.getByTestId('new-article')).toHaveAccessibleName(TEXT.en.newArticle);
  expect((await toolButton(page, 'new-article')).label).toBe(false);
  expect(await clippedInHead(page)).toEqual([]);
});

/** 筛选条件的小标签现在的样子。 */
async function chipShape(page: Page): Promise<{ lines: number; cut: boolean; inside: boolean; below: boolean }> {
  return page.evaluate(() => {
    const chip = document.querySelector('.list-head .chip')!;
    const words = chip.querySelector('.chip-text')!;
    const box = chip.getBoundingClientRect();
    const inner = words.getBoundingClientRect();
    const tools = document.querySelector('[data-testid="list-tools"]')!.getBoundingClientRect();
    return {
      // 文字占了几行
      lines: Math.round(inner.height / parseFloat(getComputedStyle(words).lineHeight)),
      // 文字有没有被截断（截断处显示省略号）
      cut: words.scrollHeight > words.clientHeight,
      // 文字整个在标签的底色里面
      inside: inner.top >= box.top && inner.bottom <= box.bottom && inner.left >= box.left && inner.right <= box.right,
      // 标签在排序那一排的下面，没有压上去
      below: box.top >= tools.bottom,
    };
  });
}

test('类别名很长、中栏又窄：筛选标签折成两行，两行还放不下用省略号；每一行里先截标签，再把类别名缩成省略号', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  const long = 'Didwjhfidhfiuweirwue';
  await writeArticle(r, '长名字', '正文', long);
  await addTag(r, 'reading');
  await addTag(r, 'a-very-long-tag-name');

  // 默认宽度：一行放得下
  await page.getByTestId(`nav-category-${long}`).click();
  const chips = page.getByTestId('filter-chips');
  await expect(chips).toContainText(`类别：${long}`);
  expect(await chipShape(page)).toEqual({ lines: 1, cut: false, inside: true, below: true });

  // 中栏最窄：折成两行，两行都在标签里面，不压到上面那一排
  await setListWidth(page, LIST_MIN);
  expect(await chipShape(page)).toEqual({ lines: 2, cut: false, inside: true, below: true });
  expect(await clippedInHead(page)).toEqual([]);

  // 名字长到两行也放不下（类别名最长 60 个字）：还是两行，末尾截断
  const longest = '很长很长的类别名'.repeat(8).slice(0, 60);
  expect([...longest]).toHaveLength(60);
  await page.getByTestId('add-category').click();
  await answerPrompt(r, longest);
  await page.getByTestId(`nav-category-${longest}`).click();
  await expect(chips).toContainText(longest);
  expect(await chipShape(page)).toEqual({ lines: 2, cut: true, inside: true, below: true });
  expect(await clippedInHead(page)).toEqual([]);
  // 标签上的“取消”还点得到
  await chips.locator('.chip button').click();
  await expect(chips).toHaveCount(0);

  // 再写一篇类别名短的，带同样两个标签
  await page.getByTestId('add-category').click();
  await answerPrompt(r, '短类别');
  await writeArticle(r, '短名字', '正文');
  await page.getByTestId('meta-category').selectOption({ label: '短类别' });
  await addTag(r, 'reading');
  await addTag(r, 'a-very-long-tag-name');
  await expect(page.getByTestId('article-row').filter({ hasText: '短名字' }).locator('.row-cat')).toHaveText('短类别');

  /** 列表里某一行：日期、类别名、标签各显示成什么样。 */
  const row = (title: string): Promise<{ date: boolean; category: { full: boolean; inside: boolean }; tags: { shown: boolean; width: number; full: boolean } }> =>
    page.getByTestId('article-row').filter({ hasText: title }).evaluate((el) => {
      const meta = el.querySelector('.row-meta')!.getBoundingClientRect();
      const date = el.querySelector('.row-date') as HTMLElement;
      const category = el.querySelector('.row-cat')!;
      const tags = el.querySelector('.row-tags')!;
      return {
        // 日期没有被挤窄
        date: date.scrollWidth <= date.clientWidth && date.getBoundingClientRect().right <= meta.right + 0.5,
        category: { full: category.scrollWidth <= category.clientWidth, inside: category.getBoundingClientRect().right <= meta.right + 0.5 },
        tags: {
          // 有没有显示出来、那一格有多宽、是不是显示全了
          shown: [...tags.querySelectorAll('.row-tag')].some((tag) => tag.getClientRects().length > 0),
          width: tags.getBoundingClientRect().width,
          full: tags.scrollWidth <= tags.clientWidth,
        },
      };
    });

  // 中栏最窄。类别名长的那一行：日期完整；类别名缩短（省略号），整个在这一行里面；标签不显示
  await setListWidth(page, LIST_MIN);
  let now = await row('长名字');
  expect(now.date).toBe(true);
  expect(now.category).toEqual({ full: false, inside: true });
  expect(now.tags.shown).toBe(false);
  await expect(page.getByTestId('article-row').filter({ hasText: '长名字' }).locator('.row-cat')).toHaveText(long);
  // 类别名短的那一行：类别名完整；剩下的那一点地方显示不下标签，就不显示——不露出半截
  now = await row('短名字');
  expect(now.date).toBe(true);
  expect(now.category).toEqual({ full: true, inside: true });
  expect(now.tags.shown).toBe(false);

  // 从最窄一点点拖宽：标签要么不显示，要么那一格至少显示得下两三个字；类别名短的那一行，类别名始终完整
  let seen = { hidden: 0, shown: 0 };
  for (let width = LIST_MIN; width <= DEFAULT_PREFS.listWidth; width += 4) {
    await setListWidth(page, width);
    for (const title of ['长名字', '短名字']) {
      const at = await row(title);
      expect(at.date, `${title} ${width}`).toBe(true);
      expect(at.category.inside, `${title} ${width}`).toBe(true);
      if (title === '短名字') expect(at.category.full, `${title} ${width}`).toBe(true);
      // 类别名还没显示全的时候，轮不到标签
      if (!at.category.full) expect(at.tags.shown, `${title} ${width}`).toBe(false);
      if (at.tags.shown) expect(at.tags.width, `${title} ${width}`).toBeGreaterThan(32);
      if (title === '短名字') seen = { hidden: seen.hidden + (at.tags.shown ? 0 : 1), shown: seen.shown + (at.tags.shown ? 1 : 0) };
    }
  }
  // 两种情况都测到了
  expect(seen.hidden).toBeGreaterThan(0);
  expect(seen.shown).toBeGreaterThan(0);

  // 默认宽度：类别名都完整；标签显示出来了，放不下的部分截掉（先截的是标签）
  await setListWidth(page, DEFAULT_PREFS.listWidth);
  for (const title of ['长名字', '短名字']) {
    now = await row(title);
    expect(now.category, title).toEqual({ full: true, inside: true });
  }
  expect(now.tags.shown).toBe(true);

  // 够宽：都完整
  await setListWidth(page, COLUMN_LIMITS.list.max);
  for (const title of ['长名字', '短名字']) {
    now = await row(title);
    expect(now.category, title).toEqual({ full: true, inside: true });
    expect(now.tags, title).toMatchObject({ shown: true, full: true });
  }
});

test('标了星的文章：中栏窄、右边的记号又多时，星先让出地方，标题至少留三个字；要么整排显示，要么整排不显示，什么都不会被裁掉', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;
  await writeArticle(r, 'Walking along the boardwalk', 'the sea, the sea', 'Diary');
  await page.getByTestId('meta-star-3').click();
  const row = page.getByTestId('article-row');
  await expect(row.locator('.stars')).toHaveCount(1);
  /** 那一行：星露出来多少（1 是整排），标题有多宽，右边有没有被裁掉。 */
  const look = (): Promise<{ stars: number; title: number; cut: boolean }> =>
    row.evaluate((el) => {
      const box = (selector: string): DOMRect => el.querySelector(selector)!.getBoundingClientRect();
      const [line, room, stars] = [box('.row-title'), box('.row-stars'), box('.stars')];
      const width = Math.max(0, Math.min(room.right, stars.right) - Math.max(room.left, stars.left));
      const height = Math.max(0, Math.min(room.bottom, stars.bottom) - Math.max(room.top, stars.top));
      return {
        stars: Math.round((100 * width * height) / (stars.width * stars.height)) / 100,
        title: box('.row-title-text').width,
        cut: box('.row-title > :last-child').right > line.right + 0.5,
      };
    });

  // 平时，中栏最窄也显示得下
  await setListWidth(page, LIST_MIN);
  expect(await look()).toMatchObject({ stars: 1, cut: false });
  // 正在搜索，又按字数排序：右边还有命中几处和字数
  await page.getByTestId('sort-key').selectOption('words');
  await page.getByTestId('search-input').fill('sea');
  await expect(row.locator('.row-hits')).toHaveText('2 matches');
  const seen = new Set<number>();
  for (let width = LIST_MIN; width <= DEFAULT_PREFS.listWidth; width += 4) {
    await setListWidth(page, width);
    const now = await look();
    expect([0, 1], `${width}`).toContain(now.stars);
    if (now.stars === 1) expect(now.title, `${width}`).toBeGreaterThanOrEqual(3 * 14);
    expect(now.cut, `${width}`).toBe(false);
    seen.add(now.stars);
  }
  expect(seen.size).toBe(2); // 两种情况都测到了
});

for (const language of ['zh', 'en'] as const) {
  test(`中栏最窄、窗口最小（${language}）：月份小计、底部合计放不下就不显示字数，按字数排序时标题让出地方；字数统计里什么都不会被裁掉`, async () => {
    r = await launch({ language });
    await createFile(r);
    const { page } = r;
    await writeArticle(r, '标题很长很长，长到一行里怎么也写不下的一篇文章', '', TEXT[language].category);
    await page.keyboard.insertText('这一段有好几千个字。'.repeat(300));
    await addTag(r, 'a-very-long-tag-name-that-does-not-fit');
    // 2012 年的日历最宽：从周日开始的闰年，要占 54 列
    await page.getByTestId('meta-inherent').click();
    await page.getByTestId('inherent-input').fill('2012-12-31T09:00');
    await page.keyboard.press('Escape');
    await setListWidth(page, LIST_MIN);
    await page.getByTestId('sort-key').selectOption('words');

    /** selector 里有哪些伸到 within 外面去了。 */
    const outside = (within: string, selector: string): Promise<string[]> =>
      page.evaluate(
        ([w, s]) => {
          const frame = document.querySelector(w!)!.getBoundingClientRect();
          return [...document.querySelectorAll(s!)]
            .filter((el) => el.getBoundingClientRect().left < frame.left - 0.5 || el.getBoundingClientRect().right > frame.right + 0.5)
            .map((el) => `${el.className} ${el.textContent}`);
        },
        [within, selector],
      );
    const words = page.locator('.row-words');
    await expect(words).toContainText('3,000');
    expect(await words.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await outside('.article-row', '.row-title > *')).toEqual([]);
    await page.getByTestId('sort-key').selectOption('inherent');
    expect(await outside('.list-group', '.list-group span')).toEqual([]);
    expect(await outside('[data-testid="list-pane"]', '[data-testid="list-foot"] *')).toEqual([]);
    // 月份小计里的字数：要么整个看得见，要么整个看不见
    const subtotal = await page.locator('.list-group-count').evaluate((el) => {
      const box = el.getBoundingClientRect();
      return [...el.children].map((x) => Math.round(Math.max(0, Math.min(box.bottom, x.getBoundingClientRect().bottom) - x.getBoundingClientRect().top)));
    });
    expect(subtotal).toEqual([16, language === 'zh' ? 16 : 0]);
    // 底部合计也一样。字数放不下时（回收站里东西很多，或者系统的字特别宽：这里把字放大）只剩篇数，不折成两行：那条线始终和右边状态栏的一样高
    const foot = page.getByTestId('list-foot');
    const total = () =>
      foot.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const bar = document.querySelector('[data-testid="statusbar"]')!.getBoundingClientRect();
        return { level: box.top === bar.top && box.bottom === bar.bottom, shown: [...el.children].map((x) => x.getBoundingClientRect().top < box.bottom) };
      });
    expect(await total()).toEqual({ level: true, shown: [true, true] });
    await foot.evaluate((el) => (el.style.fontSize = '30px'));
    expect(await total()).toEqual({ level: true, shown: [true, false] });
    await foot.evaluate((el) => (el.style.fontSize = ''));

    await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(900, 560));
    await expect.poll(() => page.evaluate(() => `${window.innerWidth}×${window.innerHeight}`)).toBe('900×560');
    await page.getByTestId('list-foot').click();
    const body = page.locator('.modal-body');
    await expect(page.getByTestId('stats-year')).toContainText('2012');
    for (const tab of ['file', 'entry']) {
      await page.getByTestId(`stats-tab-${tab}`).click();
      expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth), tab).toBe(true);
      expect(await outside('.modal-body', '.modal-body *'), tab).toEqual([]);
      // 数都是完整的，只有名称可以用省略号
      const cut = await body.evaluate((el) =>
        [...el.querySelectorAll('td, dd, .stats-month-words, .stats-readout')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent),
      );
      expect(cut, tab).toEqual([]);
    }
  });
}

for (const language of ['zh', 'en'] as const) {
  const text = TEXT[language];

  test(`编辑区最窄的时候（${language}）：查找条整个在编辑区里面，输入框跟着变窄，查找和替换照常能用`, async () => {
    r = await launch({ language });
    await createFile(r);
    const { page } = r;
    await writeArticle(r, 'Find me', 'alpha beta alpha', text.category);
    // 最小的窗口加默认的栏宽：编辑区正好是它的最小宽度
    await setWindowWidth(r, WINDOW_MIN_WIDTH);
    expect(await page.evaluate(() => document.querySelector('[data-testid="editor-pane"]')!.getBoundingClientRect().width)).toBe(EDITOR_MIN_WIDTH);
    const errors = await watchErrors(page);

    await doc(r).click();
    await page.keyboard.press(`${MOD}+f`);
    await expect(page.getByTestId('findbar')).toBeVisible();
    await page.getByTestId('find-toggle-replace').click();
    await expect(page.getByTestId('replace-input')).toBeVisible();
    const find = page.getByTestId('find-input');

    const shape = (): Promise<{ outside: string[]; inputs: number[]; right: number }> =>
      page.evaluate(() => {
        const area = document.querySelector('.editor-area')!.getBoundingClientRect();
        const bar = document.querySelector('[data-testid="findbar"]')!;
        const box = bar.getBoundingClientRect();
        const outside: string[] = [];
        if (box.left < area.left || box.right > area.right) outside.push(`bar ${box.left}..${box.right} in ${area.left}..${area.right}`);
        for (const el of bar.querySelectorAll('input, button, .find-count')) {
          const b = el.getBoundingClientRect();
          if (b.left < box.left || b.right > box.right) outside.push(`${el.tagName}.${el.className} ${b.left}..${b.right}`);
        }
        return {
          outside,
          inputs: [...bar.querySelectorAll('input')].map((i) => i.getBoundingClientRect().width),
          right: area.right - box.right,
        };
      });

    // 整个查找条，连同里面每一个输入框、按钮，都在编辑区里；两个输入框一样宽
    let now = await shape();
    expect(now.outside).toEqual([]);
    expect(now.inputs).toHaveLength(2);
    expect(now.inputs[0]).toBe(now.inputs[1]);
    expect(now.inputs[0]).toBeGreaterThanOrEqual(72);
    expect(now.inputs[0]).toBeLessThan(210);
    // 查找框窄了：完整的提示放不下就换成短的，放得下就不换；显示出来的那一句是全的。
    // 英文那句长，最窄的时候放不下——“换成短的”这一步靠它测到。
    const longFits = !(await hintClipped(find, text.findLong));
    if (language === 'en') expect(longFits).toBe(false);
    await expect(find).toHaveAttribute('placeholder', longFits ? text.findLong : text.findShort);
    expect(await hintClipped(find)).toBe(false);

    // 照常能用
    await find.fill('alpha');
    await expect(page.getByTestId('find-count')).toHaveText(/^[12] \/ 2$/); // 从光标所在处找起，停在哪一处都行
    await page.getByTestId('replace-input').fill('gamma');
    await page.getByTestId('replace-all').click();
    await expect(doc(r)).toHaveText('gamma beta gamma');
    expect((await shape()).outside).toEqual([]);

    // 编辑区宽了：输入框回到平时的宽度，提示回到完整的那一句
    await setWindowWidth(r, 1280);
    now = await shape();
    expect(now.outside).toEqual([]);
    expect(now.inputs).toEqual([210, 210]);
    expect(now.right).toBe(26);
    await find.fill('');
    await expect(find).toHaveAttribute('placeholder', text.findLong);
    expect(await hintClipped(find)).toBe(false);
    expect(await errors()).toEqual([]);
  });
}

/** 编辑区里现在展开着的那个浮层在哪儿（都是窗口里的坐标）。 */
async function popoverAt(page: Page, menu: string): Promise<{ left: number; right: number; button: number; pane: { left: number; right: number }; scrolled: number }> {
  return page.evaluate((id) => {
    const pop = document.querySelector(`[data-testid="${id}"]`)!.closest('.popover')!;
    const box = pop.getBoundingClientRect();
    const pane = document.querySelector('[data-testid="editor-pane"]')!.getBoundingClientRect();
    return {
      left: box.left,
      right: box.right,
      // 它的按钮的左边：浮层平时和这里对齐
      button: pop.parentElement!.getBoundingClientRect().left,
      pane: { left: pane.left, right: pane.right },
      // 纸面横向滚动到了哪里
      scrolled: document.querySelector('[data-testid="editor-scroll"]')!.scrollLeft,
    };
  }, menu);
}

const POPOVERS = [
  { button: 'meta-inherent', menu: 'inherent-menu' },
  { button: 'meta-add-tag', menu: 'tag-menu' },
  { button: 'tb-font', menu: 'font-menu' },
  { button: 'tb-size', menu: 'size-menu' },
  { button: 'tb-cite', menu: 'cite-menu' },
] as const;

for (const language of ['zh', 'en'] as const) {
  test(`编辑区最窄的时候（${language}）：固有时间、标签、字体、字号、引用的浮层整个在编辑区里面，展开它们纸面不会横着滚动；纸面放大缩小了也一样`, async () => {
    r = await launch({ language });
    await createFile(r);
    const { page } = r;
    await writeArticle(r, '浮层', '需要调整的文字', TEXT[language].category);
    await addTag(r, 'reading');
    await setWindowWidth(r, WINDOW_MIN_WIDTH);
    expect(await page.evaluate(() => document.querySelector('[data-testid="editor-pane"]')!.getBoundingClientRect().width)).toBe(EDITOR_MIN_WIDTH);
    const errors = await watchErrors(page);

    const scrolled = (): Promise<number> => page.evaluate(() => document.querySelector('[data-testid="editor-scroll"]')!.scrollLeft);
    /** 展开一个浮层，看它是不是整个在编辑区里面（离两边至少 8 像素），纸面有没有因此横着滚动。留着不收起。 */
    const openInside = async (which: (typeof POPOVERS)[number]): Promise<Awaited<ReturnType<typeof popoverAt>>> => {
      // 纸面放得很大时按钮可能在看不见的地方：先滚到看得见（这一下滚动是应该的），再记位置
      await page.getByTestId(which.button).scrollIntoViewIfNeeded();
      const before = await scrolled();
      await page.getByTestId(which.button).click();
      await expect(page.getByTestId(which.menu)).toBeVisible();
      const at = await popoverAt(page, which.menu);
      expect(at.left, which.menu).toBeGreaterThanOrEqual(at.pane.left + 8 - 0.5);
      expect(at.right, which.menu).toBeLessThanOrEqual(at.pane.right - 8 + 0.5);
      expect(at.scrolled, which.menu).toBe(before);
      return at;
    };
    const close = async (which: (typeof POPOVERS)[number]): Promise<void> => {
      await page.keyboard.press('Escape');
      await expect(page.getByTestId(which.menu)).toHaveCount(0);
    };

    // 纸面原大小、放到最大、缩到最小：这几个浮层都整个在编辑区里
    for (const zoom of [100, 300, 50]) {
      await setZoom(page, zoom);
      for (const which of POPOVERS) {
        await openInside(which);
        await close(which);
      }
    }
    await page.getByTestId('zoom-value').click();
    await expect(page.getByTestId('zoom-value')).toHaveText('100%');

    // 挪过位置的浮层照常能用：加一个标签、改一次字号
    await addTag(r, 'narrow');
    await expect(page.getByTestId('meta-tag')).toHaveCount(2);
    await doc(r).click();
    await page.keyboard.press(`${MOD}+a`);
    await openInside(POPOVERS[3]);
    await page.getByTestId('size-menu').locator('[data-size="18"]').first().click();
    await expect(doc(r).locator('span[style*="font-size: 18pt"]')).toHaveText('需要调整的文字');

    // 浮层展开着的时候编辑区变宽了：它回到平时的位置（和按钮左边对齐）；再变窄，又挪回编辑区里
    const narrow = await openInside(POPOVERS[0]);
    expect(narrow.left).toBeLessThan(narrow.button - 1);
    await setWindowWidth(r, 1280);
    await expect.poll(async () => { const at = await popoverAt(page, 'inherent-menu'); return Math.abs(at.left - at.button); }).toBeLessThan(0.5);
    await setWindowWidth(r, WINDOW_MIN_WIDTH);
    await expect.poll(async () => { const at = await popoverAt(page, 'inherent-menu'); return at.right - (at.pane.right - 8); }).toBeLessThanOrEqual(0.5);
    expect((await popoverAt(page, 'inherent-menu')).left).toBeGreaterThanOrEqual(narrow.pane.left + 8 - 0.5);
    await close(POPOVERS[0]);

    expect(await errors()).toEqual([]);
  });
}

/** 纸、正文那一栏、标题下面那一行现在的样子（都是屏幕上的像素）。 */
async function paperShape(page: Page): Promise<{
  sideways: boolean;
  room: number;
  paper: number;
  margins: [number, number];
  text: number;
  body: number;
  dateCut: boolean;
  problems: string[];
}> {
  return page.evaluate(() => {
    const scroll = document.querySelector('[data-testid="editor-scroll"]')!;
    const style = getComputedStyle(scroll);
    const paper = document.querySelector('.page')!.getBoundingClientRect();
    const title = document.querySelector('[data-testid="title-input"]')!.getBoundingClientRect();
    const bar = document.querySelector('[data-testid="meta-bar"]')!;
    const row = bar.getBoundingClientRect();
    const date = bar.querySelector('[data-testid="meta-inherent"] span')!;
    const problems: string[] = [];
    // 这一行里的每一样：整个在这一行的范围里；它里面的字、图标、按钮，整个在它自己的框里
    for (const item of bar.querySelectorAll('.meta-pill, .tag-chip, .meta-add')) {
      const box = item.getBoundingClientRect();
      const name = `${item.className.trim()} "${(item.textContent ?? '').trim().slice(0, 14)}"`;
      if (box.left < row.left - 0.5 || box.right > row.right + 0.5) problems.push(`${name} sticks out of the row: ${box.left}..${box.right} in ${row.left}..${row.right}`);
      for (const inner of item.querySelectorAll(':scope > span, :scope > svg, :scope > select, :scope > button')) {
        const b = inner.getBoundingClientRect();
        if (b.width === 0) continue;
        if (b.top < box.top - 0.5 || b.bottom > box.bottom + 0.5 || b.left < box.left - 0.5 || b.right > box.right + 0.5) {
          problems.push(`${name}: its ${inner.tagName.toLowerCase()} is outside its frame (${Math.round(b.width)}x${Math.round(b.height)} in ${Math.round(box.width)}x${Math.round(box.height)})`);
        }
      }
    }
    return {
      // 纸面有没有宽到要横着滚动
      sideways: scroll.scrollWidth > scroll.clientWidth,
      // 编辑区里能放纸的宽度
      room: scroll.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      paper: paper.width,
      // 纸的左、右留白
      margins: [title.left - paper.left, paper.right - title.right],
      // 正文那一栏的宽度（标题、标题下面那一行、正文都是这么宽）
      text: title.width,
      body: document.querySelector('.page-body .jp-doc')!.getBoundingClientRect().width,
      // 日期有没有显示不全
      dateCut: date.scrollWidth > date.clientWidth,
      problems,
    };
  });
}

for (const language of ['zh', 'en'] as const) {
  test(`纸面放大、编辑区又不宽（${language}）：留白先让出来，正文栏不会被挤没；标题下面那一行里，日期和别的字都在各自的框里`, async () => {
    r = await launch({ language });
    await createFile(r);
    const { page } = r;
    await writeArticle(r, '放大', '放大以后这一段字照样一行能排下好几个', TEXT[language].category);
    await addTag(r, 'reading');
    const errors = await watchErrors(page);

    /** 纸的留白平时这么宽；正文栏保底这么宽。两个数都随显示比例放大。 */
    const MARGIN = 64;
    const TEXT_MIN = 204;
    /** 留白最少剩这么多，不随显示比例变。 */
    const MARGIN_MIN = 16;
    // 三种情形各遇到了几次：留白没动、留白让了一部分（正文栏正好保底）、留白让到头了
    const seen = { untouched: 0, partly: 0, minimum: 0 };

    // 窗口最小时编辑区最窄；默认大小的窗口里宽一些
    for (const windowWidth of [WINDOW_MIN_WIDTH, 1040]) {
      await setWindowWidth(r, windowWidth);
      for (const zoom of ZOOMS) {
        await setZoom(page, zoom);
        const z = zoom / 100;
        const at = await paperShape(page);
        const where = `${windowWidth} @ ${zoom}%`;

        // 纸不比编辑区宽，不用横着滚动；左右留白一样宽
        expect(at.sideways, where).toBe(false);
        expect(at.paper, where).toBeLessThanOrEqual(at.room + 0.5);
        expect(Math.abs(at.margins[0] - at.margins[1]), where).toBeLessThan(1);
        const margin = at.margins[0];
        // 留白不超过平时的宽度，也不少于最少的那一点
        expect(margin, where).toBeLessThanOrEqual(MARGIN * z + 0.5);
        expect(margin, where).toBeGreaterThanOrEqual(MARGIN_MIN - 0.5);
        // 正文栏：只要留白还没让到头，就不窄于保底的宽度
        if (margin > MARGIN_MIN + 0.5) expect(at.text, where).toBeGreaterThanOrEqual(TEXT_MIN * z - 1);
        // 留白是因为正文栏不够宽才让的：让了，就说明正文栏正好是保底的宽度
        if (margin < MARGIN * z - 0.5 && margin > MARGIN_MIN + 0.5) expect(Math.abs(at.text - TEXT_MIN * z), where).toBeLessThan(1);
        if (margin >= MARGIN * z - 0.5) seen.untouched++;
        else if (margin > MARGIN_MIN + 0.5) seen.partly++;
        else seen.minimum++;
        // 标题下面那一行、正文，都和正文栏一样宽
        expect(Math.abs(at.body - at.text), where).toBeLessThan(1);

        // 标题下面那一行：每一样都在这一行里，里面的字都在各自的框里；日期显示得全
        expect(at.problems, where).toEqual([]);
        expect(at.dateCut, where).toBe(false);
      }
    }
    // 三种情形都测到了
    expect(seen.untouched).toBeGreaterThan(0);
    expect(seen.partly).toBeGreaterThan(0);
    expect(seen.minimum).toBeGreaterThan(0);

    // 不放大的时候，纸的样子和原来一样：编辑区最窄时留白还是 64，正文栏 204
    await setWindowWidth(r, WINDOW_MIN_WIDTH);
    await setZoom(page, 100);
    let now = await paperShape(page);
    expect(now.margins).toEqual([MARGIN, MARGIN]);
    expect(now.text).toBe(TEXT_MIN);

    // 名字特别长的类别、标签（最长都是 60 个字）：缩短成一行，末尾省略号，不折行、不出框；放到最大也一样
    const long = (language === 'zh' ? '很长很长的名字' : 'A very long name ').repeat(9).slice(0, 60).trim();
    await addTag(r, long);
    await page.getByTestId('meta-category').selectOption({ label: TEXT[language].newCategory });
    await answerPrompt(r, long);
    await expect(page.getByTestId('meta-category').locator('option:checked')).toHaveText(long);
    const chip = page.getByTestId('meta-tag').filter({ hasText: long });
    for (const zoom of [100, 300]) {
      await setZoom(page, zoom);
      now = await paperShape(page);
      expect(now.problems, `${zoom}%`).toEqual([]);
      expect(now.sideways, `${zoom}%`).toBe(false);
      // 长标签占满一行，名字截短了
      expect(await chip.evaluate((el) => el.getBoundingClientRect().height)).toBe(24);
      expect(await chip.locator('.tag-chip-name').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    }
    // 截短了的标签，后面的“去掉”照样点得到
    await chip.locator('button').click();
    await expect(chip).toHaveCount(0);
    await expect(page.getByTestId('meta-tag')).toHaveCount(1);

    expect(await errors()).toEqual([]);
  });
}
