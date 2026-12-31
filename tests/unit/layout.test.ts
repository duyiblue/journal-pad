import { describe, expect, it } from 'vitest';
import { sanitizePrefs } from '../../src/main/app/config';
import { COLUMN_LIMITS, EDITOR_MIN_WIDTH, SPLITTER_WIDTH, WINDOW_MIN_WIDTH } from '../../src/shared/layout';
import { DEFAULT_PREFS } from '../../src/shared/types';

const S = COLUMN_LIMITS.sidebar;
const L = COLUMN_LIMITS.list;

// 窗口放不下时谁先让，由样式表决定：在真实页面里核对（tests/e2e/layout.e2e.ts）。
describe('三栏布局的尺寸', () => {
  it('各个数字彼此相容：最小的窗口放得下三栏的最小宽度，也原样放得下默认的栏宽', () => {
    const { sidebarWidth, listWidth } = DEFAULT_PREFS;
    const needed = (sidebar: number, list: number): number => sidebar + list + EDITOR_MIN_WIDTH + 2 * SPLITTER_WIDTH;
    expect(needed(S.min, L.min)).toBeLessThanOrEqual(WINDOW_MIN_WIDTH);
    expect(needed(sidebarWidth, listWidth)).toBeLessThanOrEqual(WINDOW_MIN_WIDTH);
    for (const [width, limits] of [[sidebarWidth, S], [listWidth, L]] as const) {
      expect(limits.min).toBeLessThan(limits.max);
      expect(width).toBeGreaterThanOrEqual(limits.min);
      expect(width).toBeLessThanOrEqual(limits.max);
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
