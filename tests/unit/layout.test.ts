import { describe, expect, it } from 'vitest';
import { sanitizePrefs } from '../../src/main/app/config';
import {
  COLUMN_LIMITS,
  dragColumn,
  EDITOR_MIN_WIDTH,
  shownColumns,
  SPLITTER_WIDTH,
  WINDOW_MIN_WIDTH,
  type ColumnKey,
  type ColumnWidths,
} from '../../src/shared/layout';
import { DEFAULT_PREFS } from '../../src/shared/types';

const S = COLUMN_LIMITS.sidebar;
const L = COLUMN_LIMITS.list;
const DEFAULTS: ColumnWidths = { sidebar: DEFAULT_PREFS.sidebarWidth, list: DEFAULT_PREFS.listWidth };
/** 给定总宽度时，左栏加中栏一共能占多宽。 */
const room = (total: number): number => total - 2 * SPLITTER_WIDTH - EDITOR_MIN_WIDTH;

/** 固定种子的随机数，失败了能原样重现。 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** 一种排法摆到屏幕上的样子：两条分隔线的位置、右栏的宽度。 */
function onScreen(shown: ColumnWidths, total: number): { line1: number; line2: number; editor: number } {
  const line1 = shown.sidebar;
  const line2 = line1 + SPLITTER_WIDTH + shown.list;
  return { line1, line2, editor: total - line2 - SPLITTER_WIDTH };
}

/** 窗口宽度带小数时，加加减减会有一点浮点误差。 */
const EPS = 1e-6;

/** 窗口不窄于最小宽度时，无论如何都必须成立的。 */
function expectSane(shown: ColumnWidths, total: number): void {
  const { line1, line2, editor } = onScreen(shown, total);
  expect(shown.sidebar).toBeGreaterThanOrEqual(S.min);
  expect(shown.list).toBeGreaterThanOrEqual(L.min);
  expect(editor).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH - EPS);
  // 两条线一左一右，中间隔着至少一个最小宽度的中栏；右边那条线连同右栏都在窗口里
  expect(line1).toBeGreaterThan(0);
  expect(line2 - line1).toBeGreaterThanOrEqual(L.min + SPLITTER_WIDTH - EPS);
  expect(line2 + SPLITTER_WIDTH + EDITOR_MIN_WIDTH).toBeLessThanOrEqual(total + EPS);
}

describe('三栏布局的尺寸规则', () => {
  it('各个数字彼此相容：最小的窗口放得下三栏的最小宽度，也原样放得下默认的栏宽', () => {
    expect(S.min + L.min + EDITOR_MIN_WIDTH + 2 * SPLITTER_WIDTH).toBeLessThanOrEqual(WINDOW_MIN_WIDTH);
    for (const [key, limits] of [['sidebar', S], ['list', L]] as const) {
      expect(limits.min).toBeLessThan(limits.max);
      expect(DEFAULTS[key]).toBeGreaterThanOrEqual(limits.min);
      expect(DEFAULTS[key]).toBeLessThanOrEqual(limits.max);
    }
    expect(shownColumns(DEFAULTS, WINDOW_MIN_WIDTH)).toEqual(DEFAULTS);
    expectSane(DEFAULTS, WINDOW_MIN_WIDTH);
  });

  it('窗口够宽：想要多宽就显示多宽', () => {
    expect(shownColumns(DEFAULTS, 1280)).toEqual(DEFAULTS);
    expect(shownColumns({ sidebar: S.max, list: L.max }, 2000)).toEqual({ sidebar: S.max, list: L.max });
    expect(shownColumns({ sidebar: S.min, list: L.min }, WINDOW_MIN_WIDTH)).toEqual({ sidebar: S.min, list: L.min });
    // 正好放满
    const total = S.max + L.max + EDITOR_MIN_WIDTH + 2 * SPLITTER_WIDTH;
    expect(shownColumns({ sidebar: S.max, list: L.max }, total)).toEqual({ sidebar: S.max, list: L.max });
    expect(onScreen({ sidebar: S.max, list: L.max }, total).editor).toBe(EDITOR_MIN_WIDTH);
  });

  it('窗口不够宽：先收右栏，右栏到了最窄再收中栏，中栏也到了最窄才收左栏', () => {
    const wanted = { sidebar: 400, list: 450 };
    // 右栏还有富余：左栏、中栏原样
    expect(shownColumns(wanted, 1300)).toEqual(wanted);
    expect(onScreen(wanted, 1300).editor).toBeGreaterThan(EDITOR_MIN_WIDTH);
    // 右栏到了最窄：中栏让，左栏不动
    let shown = shownColumns(wanted, 1100);
    expect(shown).toEqual({ sidebar: 400, list: room(1100) - 400 });
    expect(shown.list).toBeGreaterThan(L.min);
    expect(onScreen(shown, 1100).editor).toBe(EDITOR_MIN_WIDTH);
    // 中栏也到了最窄：左栏让
    shown = shownColumns(wanted, WINDOW_MIN_WIDTH);
    expect(shown).toEqual({ sidebar: room(WINDOW_MIN_WIDTH) - L.min, list: L.min });
    expect(onScreen(shown, WINDOW_MIN_WIDTH).editor).toBe(EDITOR_MIN_WIDTH);
    expectSane(shown, WINDOW_MIN_WIDTH);
  });

  it('不管偏好里是什么、窗口多宽：两条分隔线一左一右、都在窗口里，三栏都不窄于自己的最小宽度', () => {
    const random = rng(1);
    for (let i = 0; i < 20_000; i++) {
      // 想要的宽度故意取得很出格（偏好读进来时本来会被收进范围，这里连这一层都不指望）
      const wanted = { sidebar: Math.round(random() * 3000 - 500), list: Math.round(random() * 3000 - 500) };
      // 窗口宽度也试带小数的（系统缩放不是整数倍时会有）
      const total = WINDOW_MIN_WIDTH + (i % 3 === 0 ? random() * 2500 : Math.round(random() * 2500));
      const shown = shownColumns(wanted, total);
      expectSane(shown, total);
      // 只会比想要的窄（想要的本身不低于最小宽度时），不会更宽
      expect(shown.sidebar).toBeLessThanOrEqual(Math.max(S.min, wanted.sidebar));
      expect(shown.list).toBeLessThanOrEqual(Math.max(L.min, wanted.list));
      // 让的次序：中栏比想要的窄，说明右栏已经到了最窄；左栏比想要的窄，说明中栏也到了最窄
      const { editor } = onScreen(shown, total);
      if (shown.list < wanted.list) expect(Math.abs(editor - EDITOR_MIN_WIDTH)).toBeLessThan(EPS);
      if (shown.sidebar < wanted.sidebar) expect(Math.abs(shown.list - L.min)).toBeLessThan(EPS);
    }
  });

  it('窗口比三栏的最小宽度之和还窄（窗口有最小宽度，正常到不了）：左栏、中栏停在最小宽度，不会出现负数', () => {
    for (const total of [0, 100, S.min + L.min, S.min + L.min + EDITOR_MIN_WIDTH]) {
      expect(shownColumns({ sidebar: 300, list: 400 }, total)).toEqual({ sidebar: S.min, list: L.min });
    }
  });
});

describe('拖分隔线', () => {
  it('范围之内指针到哪线到哪，只改被拖的那一栏', () => {
    expect(dragColumn('sidebar', DEFAULTS, 1280, 263)).toEqual({ sidebar: 263, list: DEFAULTS.list });
    expect(dragColumn('list', DEFAULTS, 1280, 417)).toEqual({ sidebar: DEFAULTS.sidebar, list: 417 });
    // 指针位置带小数时取整
    expect(dragColumn('sidebar', DEFAULTS, 1280, 199.6).sidebar).toBe(200);
    expect(dragColumn('list', DEFAULTS, 1280, 350.2).list).toBe(350);
  });

  it('拖过头：停在这一栏的最小、最大宽度上', () => {
    expect(dragColumn('sidebar', DEFAULTS, 2000, -400).sidebar).toBe(S.min);
    expect(dragColumn('sidebar', DEFAULTS, 2000, 5000).sidebar).toBe(S.max);
    expect(dragColumn('list', DEFAULTS, 2000, -400).list).toBe(L.min);
    expect(dragColumn('list', DEFAULTS, 2000, 5000).list).toBe(L.max);
  });

  it('拖右边那条线：最远停在“右栏最窄”的地方，右栏不会被挤没；左边那条线不动', () => {
    const total = 1000;
    const next = dragColumn('list', DEFAULTS, total, 5000);
    expect(next).toEqual({ sidebar: DEFAULTS.sidebar, list: room(total) - DEFAULTS.sidebar });
    expect(next.list).toBeLessThan(L.max);
    const shown = shownColumns(next, total);
    expect(shown).toEqual(next);
    expect(onScreen(shown, total).editor).toBe(EDITOR_MIN_WIDTH);
  });

  it('拖左边那条线：右栏先让，然后中栏让；中栏也到了最窄，线就停住，到不了右边那条线', () => {
    const total = 1000;
    // 右栏还有富余：中栏原样平移
    let next = dragColumn('sidebar', DEFAULTS, total, 250);
    expect(shownColumns(next, total)).toEqual({ sidebar: 250, list: DEFAULTS.list });
    // 右栏到了最窄：中栏让，线仍然跟着指针
    next = dragColumn('sidebar', DEFAULTS, total, 380);
    expect(next).toEqual({ sidebar: 380, list: DEFAULTS.list }); // 中栏“想要的宽度”没有被改掉
    let shown = shownColumns(next, total);
    expect(shown).toEqual({ sidebar: 380, list: room(total) - 380 });
    expect(shown.list).toBeLessThan(DEFAULTS.list);
    expect(onScreen(shown, total).editor).toBe(EDITOR_MIN_WIDTH);
    // 中栏也到了最窄：线停住
    next = dragColumn('sidebar', DEFAULTS, total, 5000);
    expect(next.sidebar).toBe(room(total) - L.min);
    expect(next.sidebar).toBeLessThan(S.max);
    shown = shownColumns(next, total);
    expect(shown).toEqual({ sidebar: room(total) - L.min, list: L.min });
    expectSane(shown, total);
    // 往回拖：地方腾出来，中栏自己宽回去
    next = dragColumn('sidebar', next, total, DEFAULTS.sidebar);
    expect(shownColumns(next, total)).toEqual(DEFAULTS);
  });

  it('随便怎么拖、窗口随便怎么变：该成立的始终成立；拖出来的宽度总能原样显示（松手后存下的就是看到的）', () => {
    const random = rng(2);
    for (let round = 0; round < 300; round++) {
      let wanted = { ...DEFAULTS };
      let total = WINDOW_MIN_WIDTH + Math.round(random() * 1400);
      for (let step = 0; step < 60; step++) {
        if (random() < 0.2) {
          // 窗口变宽或变窄：想要的宽度不变，显示的宽度跟着窗口重算
          total = WINDOW_MIN_WIDTH + (random() < 0.3 ? 0 : Math.round(random() * 1400));
          expectSane(shownColumns(wanted, total), total);
          continue;
        }
        const column: ColumnKey = random() < 0.5 ? 'sidebar' : 'list';
        const other: ColumnKey = column === 'sidebar' ? 'list' : 'sidebar';
        const before = shownColumns(wanted, total);
        // 指针拖到的位置：常常远在能到的范围之外
        const width = before[column] + (random() * 2400 - 1200);
        const next = dragColumn(column, wanted, total, width);
        const shown = shownColumns(next, total);

        expectSane(shown, total);
        expect(next[other]).toBe(wanted[other]);
        expect(Number.isInteger(next[column])).toBe(true);
        expect(next[column]).toBeGreaterThanOrEqual(COLUMN_LIMITS[column].min);
        expect(next[column]).toBeLessThanOrEqual(COLUMN_LIMITS[column].max);
        // 存下的就是看到的
        expect(shown[column]).toBe(next[column]);
        // 拖右边那条线，左边那条线不动
        if (column === 'list') expect(shown.sidebar).toBe(before.sidebar);
        // 线跟着指针：没到头就正好在指针处；到头了就停在最远处，而且是朝指针那一边的最远处
        const reached = shown[column];
        if (reached !== Math.round(width)) {
          const farther = dragColumn(column, wanted, total, width < reached ? -1e6 : 1e6)[column];
          expect(reached).toBe(farther);
        }
        wanted = next;
      }
    }
  });
});

describe('偏好里的栏宽', () => {
  it('读进来时收进允许的范围；不是数字的用原来的值', () => {
    expect(sanitizePrefs({ sidebarWidth: 10, listWidth: 10 })).toMatchObject({ sidebarWidth: S.min, listWidth: L.min });
    expect(sanitizePrefs({ sidebarWidth: 9999, listWidth: 9999 })).toMatchObject({ sidebarWidth: S.max, listWidth: L.max });
    expect(sanitizePrefs({ sidebarWidth: 250.4, listWidth: 333.5 })).toMatchObject({ sidebarWidth: 250, listWidth: 334 });
    expect(sanitizePrefs({ sidebarWidth: 'wide', listWidth: Number.NaN })).toMatchObject(DEFAULT_PREFS);
    expect(sanitizePrefs({})).toEqual(DEFAULT_PREFS);
  });
});

describe('偏好里引用的显示方式', () => {
  it('读进来时只认那几种；不认识的用原来的值', () => {
    expect(DEFAULT_PREFS).toMatchObject({ citeShow: 'date', citeParen: true });
    expect(sanitizePrefs({ citeShow: 'both', citeParen: false })).toMatchObject({ citeShow: 'both', citeParen: false });
    expect(sanitizePrefs({ citeShow: 'author', citeParen: 'yes' })).toMatchObject({ citeShow: 'date', citeParen: true });
    const mine = { ...DEFAULT_PREFS, citeShow: 'title' as const, citeParen: false };
    expect(sanitizePrefs({ citeShow: 42, citeParen: null }, mine)).toMatchObject({ citeShow: 'title', citeParen: false });
  });
});
