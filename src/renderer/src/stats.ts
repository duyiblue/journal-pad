/**
 * 整个文件的统计：每天、每月、各类别、各标签写了多少。
 * 每篇文章的字数都在它的元数据里，从那里汇总就行，不用读正文。纯函数，不依赖界面。
 */

import { daysInMonth, stampDay, weekdayOf } from '../../shared/time';
import type { ArticleMeta, DayWords, WordsWritten } from '../../shared/types';

export interface Totals {
  entries: number;
  words: number;
  /** 平均每篇多少字。 */
  average: number;
  /** 有文章的天数（按固有时间）。 */
  days: number;
}

export function totalsOf(articles: readonly ArticleMeta[]): Totals {
  const entries = articles.length;
  const words = articles.reduce((n, a) => n + a.words, 0);
  return { entries, words, average: entries ? Math.round(words / entries) : 0, days: new Set(articles.map((a) => stampDay(a.inherent))).size };
}

const NOTHING: WordsWritten = { added: 0, removed: 0, entries: 0 };

function plus(a: WordsWritten, b: WordsWritten): WordsWritten {
  return { added: a.added + b.added, removed: a.removed + b.removed, entries: a.entries + b.entries };
}

/** 按固有时间：每一天的文章有几篇、一共多少字。和“实际动笔”的日志（Vault.writingLog）形状一样，同一套图都能画。 */
export function daysByDate(articles: readonly ArticleMeta[]): DayWords[] {
  const days = new Map<string, DayWords>();
  for (const a of articles) {
    const day = stampDay(a.inherent);
    days.set(day, { day, ...plus(days.get(day) ?? NOTHING, { added: a.words, removed: 0, entries: 1 }) });
  }
  return [...days.values()];
}

export interface YearWords {
  year: string;
  total: WordsWritten;
  /** 十二个月，一月在前。 */
  months: WordsWritten[];
  /** 'YYYY-MM-DD' → 那天；没有的日子不在里面。 */
  days: Map<string, DayWords>;
}

/** 把每天的数归到各年、各月。只有有内容的年份，从旧到新。 */
export function yearsOf(days: readonly DayWords[]): YearWords[] {
  const years = new Map<string, YearWords>();
  for (const d of days) {
    const year = d.day.slice(0, 4);
    const month = Number(d.day.slice(5, 7)) - 1;
    let y = years.get(year);
    if (!y) years.set(year, (y = { year, total: NOTHING, months: Array<WordsWritten>(12).fill(NOTHING), days: new Map() }));
    y.total = plus(y.total, d);
    y.months[month] = plus(y.months[month]!, d);
    y.days.set(d.day, d);
  }
  return [...years.values()].sort((a, b) => (a.year < b.year ? -1 : 1));
}

/** 一年的日历：一列是一个星期（周一到周日），一格是一天（'YYYY-MM-DD'）；头尾不属于这一年的格子是 null。 */
export function calendarOf(year: string): (string | null)[][] {
  const cells: (string | null)[] = Array<null>((weekdayOf(Number(year), 1, 1) + 6) % 7).fill(null);
  for (let month = 1; month <= 12; month++) {
    for (let day = 1; day <= daysInMonth(Number(year), month); day++) {
      cells.push(`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
    }
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

/**
 * 日历图上一格有多深：0 是没写，1 到 4 由浅到深。
 * 按这一年里写了字的日子分成四等份，而不是拿最多的那天当满格：偶尔有一天写得特别多时，别的日子照样分得出深浅。
 */
export function levelsOf(days: Iterable<WordsWritten>): (words: number) => number {
  const sorted = [...days].map((d) => d.added).filter((n) => n > 0).sort((a, b) => a - b);
  const steps = [1, 2, 3].map((q) => sorted[Math.floor((sorted.length * q) / 4)] ?? 0);
  return (words) => (words > 0 ? 1 + steps.filter((step) => words >= step).length : 0);
}

export interface GroupWords {
  id: string;
  name: string;
  entries: number;
  words: number;
}

/** 各类别（或各标签）有几篇、多少字，字数多的在前；一篇都没有的不列。idsOf：一篇文章算在哪几个里。 */
export function groupWords(
  articles: readonly ArticleMeta[],
  groups: readonly { id: string; name: string }[],
  idsOf: (a: ArticleMeta) => readonly string[],
): GroupWords[] {
  const byId = new Map(groups.map((g) => [g.id, { id: g.id, name: g.name, entries: 0, words: 0 }]));
  for (const a of articles) {
    for (const id of idsOf(a)) {
      const g = byId.get(id);
      if (!g) continue;
      g.entries++;
      g.words += a.words;
    }
  }
  return [...byId.values()].filter((g) => g.entries > 0).sort((a, b) => b.words - a.words);
}

/** 字数最多的几篇，多的在前。 */
export function longestOf(articles: readonly ArticleMeta[], count: number): ArticleMeta[] {
  return [...articles].sort((a, b) => b.words - a.words).slice(0, count);
}
