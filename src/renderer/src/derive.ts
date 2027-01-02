/** 文章列表的筛选、排序、分组与计数。纯函数，不依赖界面。 */

import { t } from '../../shared/i18n';
import { stampDay, stampMonth, stampYear, toLocalStamp } from '../../shared/time';
import type { ArticleMeta, SortKey, Stars } from '../../shared/types';

/** noted：有批注的文章。 */
export type Nav = { kind: 'all' } | { kind: 'noted' } | { kind: 'category'; id: string } | { kind: 'trash' };

export type TimeSel =
  | { kind: 'year'; year: string } // 'YYYY'
  | { kind: 'month'; month: string } // 'YYYY-MM'
  | { kind: 'range'; from: string; to: string }; // 'YYYY-MM-DD'，任一端可为空串表示不限

export interface ViewFilter {
  nav: Nav;
  tagIds: string[];
  /** 选了多个标签时：all = 同时具有全部；any = 具有任意一个。 */
  tagMode: 'all' | 'any';
  /** 选了几种就是其中任意一种：一篇文章只有一个星数。空的是不限。 */
  stars: Stars[];
  time: TimeSel | null;
}

export function matchesFilter(a: ArticleMeta, f: ViewFilter): boolean {
  if (f.nav.kind === 'trash') {
    if (a.deletedAt === null) return false;
  } else {
    if (a.deletedAt !== null) return false;
    if (f.nav.kind === 'noted' && a.noteCount === 0) return false;
    if (f.nav.kind === 'category' && a.categoryId !== f.nav.id) return false;
  }
  if (f.tagIds.length > 0) {
    const has = (t: string): boolean => a.tagIds.includes(t);
    if (f.tagMode === 'all' ? !f.tagIds.every(has) : !f.tagIds.some(has)) return false;
  }
  if (f.stars.length > 0 && !f.stars.includes(a.stars)) return false;
  return matchesTime(a.inherent, f.time);
}

/** 一个日期时间在不在选定的时间范围里。 */
export function matchesTime(stamp: string, sel: TimeSel | null): boolean {
  if (!sel) return true;
  if (sel.kind === 'year') return stampYear(stamp) === sel.year;
  if (sel.kind === 'month') return stampMonth(stamp) === sel.month;
  const day = stampDay(stamp);
  return (!sel.from || day >= sel.from) && (!sel.to || day <= sel.to);
}

const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

export function sortArticles(list: ArticleMeta[], key: SortKey, desc: boolean): ArticleMeta[] {
  const dir = desc ? -1 : 1;
  const tie = (a: ArticleMeta, b: ArticleMeta): number => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
  let cmp: (a: ArticleMeta, b: ArticleMeta) => number;
  switch (key) {
    case 'created':
      cmp = (a, b) => a.createdAt - b.createdAt;
      break;
    case 'edited':
      cmp = (a, b) => a.editedAt - b.editedAt;
      break;
    case 'title':
      cmp = (a, b) => collator.compare(a.title, b.title);
      break;
    case 'words':
      cmp = (a, b) => a.words - b.words;
      break;
    default:
      cmp = (a, b) => (a.inherent < b.inherent ? -1 : a.inherent > b.inherent ? 1 : 0);
  }
  return [...list].sort((a, b) => dir * (cmp(a, b) || tie(a, b)));
}

export interface YearCount {
  year: string;
  count: number;
  months: { month: string; count: number }[];
}

export interface Counts {
  total: number;
  /** 其中有批注的。 */
  noted: number;
  trash: number;
  byCategory: Map<string, number>;
  byTag: Map<string, number>;
  /** 没有星的、一颗、两颗、三颗的各有几篇。 */
  byStars: number[];
  /** 按固有时间统计，新的在前。 */
  years: YearCount[];
}

export function buildCounts(articles: Iterable<ArticleMeta>): Counts {
  const byCategory = new Map<string, number>();
  const byTag = new Map<string, number>();
  const byStars = [0, 0, 0, 0];
  const months = new Map<string, number>();
  let total = 0;
  let noted = 0;
  let trash = 0;
  for (const a of articles) {
    if (a.deletedAt !== null) {
      trash++;
      continue;
    }
    total++;
    if (a.noteCount > 0) noted++;
    byCategory.set(a.categoryId, (byCategory.get(a.categoryId) ?? 0) + 1);
    for (const t of a.tagIds) byTag.set(t, (byTag.get(t) ?? 0) + 1);
    byStars[a.stars]!++;
    const m = stampMonth(a.inherent);
    months.set(m, (months.get(m) ?? 0) + 1);
  }
  const yearMap = new Map<string, YearCount>();
  for (const [month, count] of [...months.entries()].sort((x, y) => (x[0] < y[0] ? 1 : -1))) {
    const year = month.slice(0, 4);
    let y = yearMap.get(year);
    if (!y) {
      y = { year, count: 0, months: [] };
      yearMap.set(year, y);
    }
    y.count += count;
    y.months.push({ month, count });
  }
  return { total, noted, trash, byCategory, byTag, byStars, years: [...yearMap.values()] };
}

/**
 * 有时间条件时，左侧栏总有一处亮着，不然列表被筛过却看不出来：选中的年份（'YYYY'）、月份（'YYYY-MM'）；
 * 月份那一行看不见（收在年份里，或者一篇都没有了）时是它的年份；没有哪一行能代表它（自定义范围，或者那一年一篇都没有了）时是日历图标（'range'）。
 */
export function litTime(sel: TimeSel | null, years: YearCount[], openYears: ReadonlySet<string>): string | null {
  if (!sel) return null;
  const chosen = sel.kind === 'year' ? sel.year : sel.kind === 'month' ? stampYear(sel.month) : null;
  const year = years.find((y) => y.year === chosen);
  if (!year) return 'range';
  const monthShown = sel.kind === 'month' && openYears.has(year.year) && year.months.some((m) => m.month === sel.month);
  return monthShown ? sel.month : year.year;
}

// ---------------------------------------------------------------------------
// 列表行（含按月分组的小标题）
// ---------------------------------------------------------------------------

/**
 * 列表里的一行。小标题只记是哪个月（'YYYY-MM'），以及这个月的篇数和字数：显示成什么字由界面按当前语言决定（monthLabel），不在这里定死。
 */
export type Row =
  | { kind: 'header'; key: string; month: string; count: number; words: number }
  | { kind: 'item'; key: string; meta: ArticleMeta };

/** 按这种顺序排的时候，一篇文章归在哪个月；不按时间排就没有（null）。 */
function groupOf(a: ArticleMeta, key: SortKey): string | null {
  if (key === 'inherent') return stampMonth(a.inherent);
  if (key === 'created') return toLocalStamp(a.createdAt).slice(0, 7);
  if (key === 'edited') return toLocalStamp(a.editedAt).slice(0, 7);
  return null;
}

/** 'YYYY-MM' → “2026年12月” / “December 2026” */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-');
  return t().time.yearMonth(Number(y), Number(m));
}

/** 按时间排序时，每个月前面插入一个小标题。 */
export function buildRows(sorted: ArticleMeta[], key: SortKey): Row[] {
  const rows: Row[] = [];
  let header = null as Extract<Row, { kind: 'header' }> | null;
  for (const meta of sorted) {
    const month = groupOf(meta, key);
    if (month !== null) {
      if (header?.month !== month) {
        header = { kind: 'header', key: `h:${month}`, month, count: 0, words: 0 };
        rows.push(header);
      }
      header.count++;
      header.words += meta.words;
    }
    rows.push({ kind: 'item', key: meta.id, meta });
  }
  return rows;
}

export function describeTimeSel(sel: TimeSel): string {
  const time = t().time;
  if (sel.kind === 'year') return time.year(Number(sel.year));
  if (sel.kind === 'month') return monthLabel(sel.month);
  if (sel.from && sel.to) return sel.from === sel.to ? sel.from : time.range(sel.from, sel.to);
  if (sel.from) return time.since(sel.from);
  if (sel.to) return time.until(sel.to);
  return time.anyTime;
}

// ---------------------------------------------------------------------------
// 状态栏右边那个“保存状态”
// ---------------------------------------------------------------------------

export interface SaveStatus {
  /**
   * saving：正在保存；stuck-here：屏幕上这篇的修改没能交给主进程；stuck-elsewhere：别的文章有修改没能交出去；
   * dirty：有未保存的修改；saved：都存好了。
   */
  kind: 'saving' | 'stuck-here' | 'stuck-elsewhere' | 'dirty' | 'saved';
  /** 有东西还没进文件（包括连主进程都还没收到的）。 */
  dirty: boolean;
  /** 有修改只在窗口里：主进程（也就是保存和崩溃恢复）拿不到。 */
  stuck: boolean;
  /** 按钮点不了。 */
  disabled: boolean;
}

/**
 * 只要还有修改没到主进程手里——刚打的字还没交出去、交出去了还没有回执，或者怎么也交不出去（不管那篇文章此刻在不在屏幕上）——就不能显示“已保存”。
 */
export function saveStatus(input: {
  saving: boolean;
  /** 主进程认为文件有未保存的修改。 */
  fileDirty: boolean;
  /** 屏幕上这篇文章的修改没能同步过去。 */
  syncFailed: boolean;
  /** 一共有几篇文章的修改没能同步过去。 */
  unsyncedCount: number;
  /** 有修改还没交给主进程，或者还没有回执。 */
  pending: boolean;
}): SaveStatus {
  const stuckHere = input.syncFailed;
  const stuckElsewhere = !stuckHere && input.unsyncedCount > 0;
  const stuck = stuckHere || stuckElsewhere;
  const dirty = input.fileDirty || stuck || input.pending;
  const kind = input.saving ? 'saving' : stuckHere ? 'stuck-here' : stuckElsewhere ? 'stuck-elsewhere' : dirty ? 'dirty' : 'saved';
  return { kind, dirty, stuck, disabled: !dirty || input.saving };
}
