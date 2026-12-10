import { expect, test, type Locator, type Page } from '@playwright/test';
import { COLUMN_LIMITS, EDITOR_MIN_WIDTH, WINDOW_MIN_WIDTH } from '../../src/shared/layout';
import { DEFAULT_PREFS } from '../../src/shared/types';
import { addTag, answerPrompt, clickMenu, createFile, doc, launch, MOD, writeArticle, type Running } from './helpers';

/**
 * 中栏、编辑区被拖到很窄时：放不下的东西换成紧凑的样子，而不是被裁掉一截。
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
  zh: { category: '日记', searchLong: '搜索所有文章（精确匹配）', searchShort: '搜索所有文章', newArticle: '新建文章', emptyTrash: '清空回收站', findLong: '在本文中查找', findShort: '查找' },
  en: { category: 'Diary', searchLong: 'Search all entries', searchShort: 'Search', newArticle: 'New Entry', emptyTrash: 'Empty Trash', findLong: 'Find in this entry', findShort: 'Find' },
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
] as const;

for (const language of ['zh', 'en'] as const) {
  test(`编辑区最窄的时候（${language}）：固有时间、标签、字体、字号的浮层整个在编辑区里面，展开它们纸面不会横着滚动；纸面放大缩小了也一样`, async () => {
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

    // 纸面原大小、放到最大、缩到最小：四个浮层都整个在编辑区里
    const zoomTo = async (button: 'zoom-in' | 'zoom-out', percent: string): Promise<void> => {
      for (let i = 0; i < 20 && (await page.getByTestId('zoom-value').textContent()) !== percent; i++) await page.getByTestId(button).click();
      await expect(page.getByTestId('zoom-value')).toHaveText(percent);
    };
    for (const zoom of ['100%', '300%', '50%'] as const) {
      await zoomTo(zoom === '50%' ? 'zoom-out' : 'zoom-in', zoom);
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
