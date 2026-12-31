import { expect, test, type Page } from '@playwright/test';
import { COLUMN_LIMITS, EDITOR_MIN_WIDTH, SPLITTER_WIDTH, WINDOW_MIN_WIDTH, type ColumnKey } from '../../src/shared/layout';
import { DEFAULT_PREFS } from '../../src/shared/types';
import { createFile, doc, launch, openFile, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

/** 左栏、中栏想要的宽度。 */
type Wanted = Record<ColumnKey, number>;
const DEFAULTS: Wanted = { sidebar: DEFAULT_PREFS.sidebarWidth, list: DEFAULT_PREFS.listWidth };
/** 指针在竖直方向上放在哪一行都一样，取窗口中间偏上的一处。 */
const Y = 300;

interface Geometry {
  /** 整个工作区的宽度。 */
  total: number;
  sidebar: number;
  list: number;
  editor: number;
  /** 两条分隔线左边缘的位置。 */
  line1: number;
  line2: number;
  /** 右栏右边缘的位置。 */
  right: number;
  /** 中栏底部的合计、右栏底部的状态栏，上沿那条线各有多高。 */
  footLine: number;
  statusLine: number;
}

/** 屏幕上此刻的样子：三栏各多宽，两条分隔线在哪，底下的两条线在哪。 */
async function geometry(page: Page): Promise<Geometry> {
  return page.evaluate(() => {
    const rect = (id: string): DOMRect => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    const ws = rect('workspace');
    const editor = rect('editor-pane');
    return {
      total: ws.width,
      sidebar: rect('sidebar').width,
      list: rect('list-pane').width,
      editor: editor.width,
      line1: rect('splitter-sidebar').left - ws.left,
      line2: rect('splitter-list').left - ws.left,
      right: editor.right - ws.left,
      footLine: ws.bottom - rect('list-foot').top,
      statusLine: ws.bottom - rect('statusbar').top,
    };
  });
}

/** 无论如何都必须成立的：三栏都不窄于各自的最小宽度，两条分隔线一左一右、都在窗口里，三栏正好铺满窗口；中栏和右栏底下的线一样高。 */
function expectSane(g: Geometry): void {
  expect(g.sidebar).toBeGreaterThanOrEqual(COLUMN_LIMITS.sidebar.min);
  expect(g.list).toBeGreaterThanOrEqual(COLUMN_LIMITS.list.min);
  expect(g.editor).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH);
  expect(g.line1).toBe(g.sidebar);
  expect(g.line2).toBe(g.sidebar + SPLITTER_WIDTH + g.list);
  expect(g.line1).toBeLessThan(g.line2);
  expect(g.line2 + SPLITTER_WIDTH + g.editor).toBe(g.total);
  expect(g.right).toBe(g.total);
  expect(g.footLine).toBe(g.statusLine);
}

/** 左栏、中栏想要多宽就有多宽；地方不够时先收右栏，右栏到了最窄再收中栏，中栏也到了最窄才收左栏。 */
async function expectShown(page: Page, wanted: Wanted): Promise<Geometry> {
  const g = await geometry(page);
  expectSane(g);
  expect(g.sidebar).toBeLessThanOrEqual(wanted.sidebar);
  expect(g.list).toBeLessThanOrEqual(wanted.list);
  if (g.sidebar < wanted.sidebar) expect(g.list).toBe(COLUMN_LIMITS.list.min);
  if (g.sidebar < wanted.sidebar || g.list < wanted.list) expect(g.editor).toBe(EDITOR_MIN_WIDTH);
  return g;
}

async function setWindowWidth(run: Running, width: number): Promise<void> {
  await run.app.evaluate(({ BrowserWindow }, w) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setContentSize(w, win.getContentSize()[1]!);
  }, width);
  await expect.poll(() => run.page.evaluate(() => window.innerWidth)).toBe(width);
}

/** 按住一条分隔线。返回按下的位置。 */
async function grab(page: Page, column: ColumnKey): Promise<number> {
  const g = await geometry(page);
  const x = column === 'sidebar' ? g.line1 : g.line2;
  await page.mouse.move(x, Y);
  await page.mouse.down();
  return x;
}

/** 把一条分隔线拖到 x 处再松手（x 可以在窗口外面）。 */
async function dragTo(page: Page, column: ColumnKey, x: number): Promise<void> {
  await grab(page, column);
  await page.mouse.move(x, Y, { steps: 4 });
  await page.mouse.up();
}

test('拖分隔线：还没松手，栏宽就已经跟着指针变了；松手后记住，下次打开还是这样', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  const start = await expectShown(page, DEFAULTS);

  // 左边那条线：左栏跟着指针变宽、变窄；中栏宽度不变，整体平移；右栏让出或收回地方
  let from = await grab(page, 'sidebar');
  await page.mouse.move(from + 50, Y, { steps: 5 });
  let g = await expectShown(page, { ...DEFAULTS, sidebar: DEFAULTS.sidebar + 50 });
  expect(g.line2).toBe(start.line2 + 50);
  expect(g.editor).toBe(start.editor - 50);
  await page.mouse.move(from - 30, Y, { steps: 5 });
  g = await expectShown(page, { ...DEFAULTS, sidebar: DEFAULTS.sidebar - 30 });
  expect(g.line2).toBe(start.line2 - 30);
  await page.mouse.up();
  await expectShown(page, { ...DEFAULTS, sidebar: DEFAULTS.sidebar - 30 });

  // 右边那条线：中栏跟着指针变；左边那条线不动
  from = await grab(page, 'list');
  await page.mouse.move(from + 80, Y, { steps: 5 });
  const wanted = { sidebar: DEFAULTS.sidebar - 30, list: DEFAULTS.list + 80 };
  g = await expectShown(page, wanted);
  expect(g.line1).toBe(DEFAULTS.sidebar - 30);
  await page.mouse.up();
  await expectShown(page, wanted);

  // 只是按了一下、没有拖：什么都不变
  await grab(page, 'sidebar');
  await page.mouse.up();
  await expectShown(page, wanted);

  // 栏宽是这台电脑上的偏好：关掉再打开还在
  await r.queueAnswer(1); // 关窗口时问“是否保存”：不保存
  await r.close();
  r = await launch({ dir: r.dir });
  await openFile(r);
  await expect(r.page.getByTestId('workspace')).toBeVisible();
  await expectShown(r.page, wanted);
});

test('双击分隔线：它左边那一栏回到默认宽度', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await dragTo(page, 'sidebar', 320);
  await dragTo(page, 'list', 800);
  const moved = { sidebar: 320, list: 800 - 320 - SPLITTER_WIDTH };
  let g = await expectShown(page, moved);

  // 提示里写着怎么恢复
  await expect(page.getByTestId('splitter-sidebar')).toHaveAttribute('title', '拖动可调整栏宽；双击恢复默认宽度');

  await page.mouse.dblclick(g.line2, Y);
  g = await expectShown(page, { sidebar: 320, list: DEFAULTS.list });
  await page.mouse.dblclick(g.line1, Y);
  g = await expectShown(page, DEFAULTS);

  // 已经是默认宽度时再双击：没有变化
  await page.mouse.dblclick(g.line1, Y);
  await expectShown(page, DEFAULTS);

  // 点了一下，紧接着又按住拖开（系统会把这第二下算进“双击”）：这是在拖，拖到哪就是哪，不会弹回默认宽度
  await page.mouse.click(g.line1, Y);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.move(g.line1 + 60, Y, { steps: 4 });
  await page.mouse.up({ clickCount: 2 });
  await expectShown(page, { ...DEFAULTS, sidebar: DEFAULTS.sidebar + 60 });
});

test('不管怎么拖：两条线不会交错，哪一栏都不会消失；拖过头时线停在能到的最远处', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  // 用最小的窗口：地方最紧，三栏的最小宽度都轮得到
  await setWindowWidth(r, WINDOW_MIN_WIDTH);
  const room = WINDOW_MIN_WIDTH - 2 * SPLITTER_WIDTH - EDITOR_MIN_WIDTH;
  const sidebarMost = room - COLUMN_LIMITS.list.min;
  expect(sidebarMost).toBeLessThan(COLUMN_LIMITS.sidebar.max);

  // 左边那条线一路往右拖：右栏先让到最窄，然后中栏让；中栏也到了最窄，线就停住——到不了右边那条线
  let from = await grab(page, 'sidebar');
  await page.mouse.move(from + 60, Y, { steps: 6 });
  let g = await expectShown(page, { ...DEFAULTS, sidebar: DEFAULTS.sidebar + 60 });
  expect(g.editor).toBe(EDITOR_MIN_WIDTH);
  expect(g.list).toBe(room - g.sidebar);
  expect(g.list).toBeLessThan(DEFAULTS.list);
  await page.mouse.move(5000, Y, { steps: 6 }); // 指针早就出了窗口
  g = await expectShown(page, { ...DEFAULTS, sidebar: sidebarMost });
  expect(g.sidebar).toBe(sidebarMost);
  expect(g.list).toBe(COLUMN_LIMITS.list.min);
  expect(g.editor).toBe(EDITOR_MIN_WIDTH);
  // 同一次拖动里往回拖：线一回到指针底下就又跟着走，中栏宽回它原来的宽度
  await page.mouse.move(from, Y, { steps: 6 });
  await expectShown(page, DEFAULTS);
  // 往左拖出窗口：左栏停在最小宽度
  await page.mouse.move(-500, Y, { steps: 6 });
  g = await geometry(page);
  expect(g.sidebar).toBe(COLUMN_LIMITS.sidebar.min);
  await page.mouse.up();
  await expectShown(page, { ...DEFAULTS, sidebar: COLUMN_LIMITS.sidebar.min });

  // 右边那条线往左拖过左边那条线：中栏停在最小宽度，左边那条线纹丝不动
  from = await grab(page, 'list');
  await page.mouse.move(20, Y, { steps: 6 });
  g = await expectShown(page, { sidebar: COLUMN_LIMITS.sidebar.min, list: COLUMN_LIMITS.list.min });
  expect(g.line1).toBe(COLUMN_LIMITS.sidebar.min);
  expect(g.list).toBe(COLUMN_LIMITS.list.min);
  // 往右拖出窗口：停在右栏的最小宽度上，右栏不会被挤没
  await page.mouse.move(5000, Y, { steps: 6 });
  const listMost = room - COLUMN_LIMITS.sidebar.min;
  expect(listMost).toBeLessThan(COLUMN_LIMITS.list.max);
  g = await expectShown(page, { sidebar: COLUMN_LIMITS.sidebar.min, list: listMost });
  expect(g.editor).toBe(EDITOR_MIN_WIDTH);
  await page.mouse.up();
  // 存下的是看到的宽度，不是指针想拖到的宽度：窗口变宽了，它也不会自己变宽
  await setWindowWidth(r, 1300);
  await expectShown(page, { sidebar: COLUMN_LIMITS.sidebar.min, list: listMost });

  // 乱拖一气（目标位置常常远在能到的范围之外），窗口也换几种宽度：
  // 每一步、松手前后，屏幕上的样子都照着规则
  let seed = 20261209;
  const random = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  let wanted: Wanted = { sidebar: COLUMN_LIMITS.sidebar.min, list: listMost };
  for (const total of [WINDOW_MIN_WIDTH, 1100, 1300]) {
    await setWindowWidth(r, total);
    await expectShown(page, wanted);
    for (let i = 0; i < 10; i++) {
      const column: ColumnKey = random() < 0.5 ? 'sidebar' : 'list';
      const { min, max } = COLUMN_LIMITS[column];
      const target = Math.round(random() * (total + 400) - 200);
      const startWidth = (await geometry(page))[column];
      from = await grab(page, column);
      await page.mouse.move(target, Y, { steps: 3 });
      if (target !== from) wanted = { ...wanted, [column]: Math.min(max, Math.max(min, startWidth + target - from)) };
      const shown = await expectShown(page, wanted);
      await page.mouse.up();
      if (target !== from) wanted = { ...wanted, [column]: shown[column] };
      expect(await expectShown(page, wanted)).toEqual(shown);
    }
  }
});

test('窗口变窄：先收右栏，再收中栏，最后收左栏，谁也不消失；窗口变宽后各栏回到原来的宽度', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '窄窗口', '窗口再窄，正文也还在。');
  await setWindowWidth(r, 1300);
  const wide = { sidebar: 400, list: 450 };
  await dragTo(page, 'sidebar', wide.sidebar);
  await dragTo(page, 'list', wide.sidebar + SPLITTER_WIDTH + wide.list);
  let g = await expectShown(page, wide);
  expect({ sidebar: g.sidebar, list: g.list }).toEqual(wide);
  expect(g.editor).toBeGreaterThan(EDITOR_MIN_WIDTH);

  // 窄一些：右栏收到最窄之后，中栏开始收，左栏还不动
  await setWindowWidth(r, 1100);
  g = await expectShown(page, wide);
  expect(g.sidebar).toBe(wide.sidebar);
  expect(g.list).toBeLessThan(wide.list);
  expect(g.list).toBeGreaterThan(COLUMN_LIMITS.list.min);
  expect(g.editor).toBe(EDITOR_MIN_WIDTH);

  // 窄到窗口的最小宽度：中栏也收到最窄了，左栏才收
  await setWindowWidth(r, WINDOW_MIN_WIDTH);
  g = await expectShown(page, wide);
  expect(g.sidebar).toBeLessThan(wide.sidebar);
  expect(g.list).toBe(COLUMN_LIMITS.list.min);
  expect(g.editor).toBe(EDITOR_MIN_WIDTH);
  await expect(doc(r)).toBeVisible();
  await r.shot('layout-narrow');

  // 在这种挤着的状态下拖：从屏幕上实际的位置拖起，线不会先跳一下
  const from = await grab(page, 'sidebar');
  expect(from).toBe(g.sidebar);
  await page.mouse.move(from - 1, Y);
  expect((await geometry(page)).line1).toBe(from - 1);
  await page.mouse.move(from, Y);
  await page.mouse.up();
  const squeezed = { ...wide, sidebar: from };
  await expectShown(page, squeezed);

  // 只是窗口窄：变宽以后，没被拖过的那一栏回到原来想要的宽度
  await setWindowWidth(r, 1300);
  g = await expectShown(page, squeezed);
  expect(g.list).toBe(wide.list);

  // 双击恢复默认宽度；默认宽度在最小的窗口里也放得下
  await page.mouse.dblclick(g.line1, Y);
  g = await geometry(page);
  await page.mouse.dblclick(g.line2, Y);
  await setWindowWidth(r, WINDOW_MIN_WIDTH);
  g = await expectShown(page, DEFAULTS);
  expect({ sidebar: g.sidebar, list: g.list }).toEqual(DEFAULTS);
});
