/** 文章列表的筛选、排序、分组与计数。纯函数，不依赖界面。 */

import { stampDay, stampMonth, stampYear, toLocalStamp } from '../../shared/time';
import type { ArticleMeta, SortKey } from '../../shared/types';

export type Nav = { kind: 'all' } | { kind: 'category'; id: string } | { kind: 'trash' };

export type TimeSel =
  | { kind: 'year'; year: string } // 'YYYY'
  | { kind: 'month'; month: string } // 'YYYY-MM'
  | { kind: 'range'; from: string; to: string }; // 'YYYY-MM-DD'，任一端可为空串表示不限

export interface ViewFilter {
  nav: Nav;
  tagIds: string[];
  /** 选了多个标签时：all = 同时具有全部；any = 具有任意一个。 */
  tagMode: 'all' | 'any';
  time: TimeSel | null;
}

export function matchesFilter(a: ArticleMeta, f: ViewFilter): boolean {
  if (f.nav.kind === 'trash') {
    if (a.deletedAt === null) return false;
  } else {
    if (a.deletedAt !== null) return false;
    if (f.nav.kind === 'category' && a.categoryId !== f.nav.id) return false;
  }
  if (f.tagIds.length > 0) {
    const has = (t: string): boolean => a.tagIds.includes(t);
    if (f.tagMode === 'all' ? !f.tagIds.every(has) : !f.tagIds.some(has)) return false;
  }
  if (f.time) {
    if (f.time.kind === 'year' && stampYear(a.inherent) !== f.time.year) return false;
    if (f.time.kind === 'month' && stampMonth(a.inherent) !== f.time.month) return false;
    if (f.time.kind === 'range') {
      const day = stampDay(a.inherent);
      if (f.time.from && day < f.time.from) return false;
      if (f.time.to && day > f.time.to) return false;
    }
  }
  return true;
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
  trash: number;
  byCategory: Map<string, number>;
  byTag: Map<string, number>;
  /** 按固有时间统计，新的在前。 */
  years: YearCount[];
}

export function buildCounts(articles: Iterable<ArticleMeta>): Counts {
  const byCategory = new Map<string, number>();
  const byTag = new Map<string, number>();
  const months = new Map<string, number>();
  let total = 0;
  let trash = 0;
  for (const a of articles) {
    if (a.deletedAt !== null) {
      trash++;
      continue;
    }
    total++;
    byCategory.set(a.categoryId, (byCategory.get(a.categoryId) ?? 0) + 1);
    for (const t of a.tagIds) byTag.set(t, (byTag.get(t) ?? 0) + 1);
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
  return { total, trash, byCategory, byTag, years: [...yearMap.values()] };
}

// ---------------------------------------------------------------------------
// 列表行（含按月分组的小标题）
// ---------------------------------------------------------------------------

export type Row = { kind: 'header'; key: string; label: string; count: number } | { kind: 'item'; key: string; meta: ArticleMeta };

function groupOf(a: ArticleMeta, key: SortKey): string {
  if (key === 'inherent') return stampMonth(a.inherent);
  if (key === 'created') return toLocalStamp(a.createdAt).slice(0, 7);
  if (key === 'edited') return toLocalStamp(a.editedAt).slice(0, 7);
  return '';
}

function groupLabel(group: string): string {
  const [y, m] = group.split('-');
  return `${Number(y)}年${Number(m)}月`;
}

/** 按时间排序时，每个月前面插入一个小标题。 */
export function buildRows(sorted: ArticleMeta[], key: SortKey): Row[] {
  const rows: Row[] = [];
  if (key === 'title') {
    for (const meta of sorted) rows.push({ kind: 'item', key: meta.id, meta });
    return rows;
  }
  let current = '';
  let header: Extract<Row, { kind: 'header' }> | null = null;
  for (const meta of sorted) {
    const g = groupOf(meta, key);
    if (g !== current) {
      current = g;
      header = { kind: 'header', key: `h:${g}`, label: groupLabel(g), count: 0 };
      rows.push(header);
    }
    header!.count++;
    rows.push({ kind: 'item', key: meta.id, meta });
  }
  return rows;
}

export function describeTimeSel(t: TimeSel): string {
  if (t.kind === 'year') return `${Number(t.year)}年`;
  if (t.kind === 'month') return groupLabel(t.month);
  if (t.from && t.to) return t.from === t.to ? t.from : `${t.from} 至 ${t.to}`;
  if (t.from) return `${t.from} 之后`;
  if (t.to) return `${t.to} 之前`;
  return '不限时间';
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
 * 只要还有交不出去的修改——不管那篇文章此刻在不在屏幕上——就不能显示“已保存”。
 */
export function saveStatus(input: {
  saving: boolean;
  /** 主进程认为文件有未保存的修改。 */
  fileDirty: boolean;
  /** 屏幕上这篇文章的修改没能同步过去。 */
  syncFailed: boolean;
  /** 一共有几篇文章的修改没能同步过去。 */
  unsyncedCount: number;
}): SaveStatus {
  const stuckHere = input.syncFailed;
  const stuckElsewhere = !stuckHere && input.unsyncedCount > 0;
  const stuck = stuckHere || stuckElsewhere;
  const dirty = input.fileDirty || stuck;
  const kind = input.saving ? 'saving' : stuckHere ? 'stuck-here' : stuckElsewhere ? 'stuck-elsewhere' : dirty ? 'dirty' : 'saved';
  return { kind, dirty, stuck, disabled: !dirty || input.saving };
}
