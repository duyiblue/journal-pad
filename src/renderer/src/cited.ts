/**
 * 被引用：一篇文章被哪些文章引用、每年各有几篇，以及哪些文章被引用得最多。
 * 每篇文章引用了谁，它的元数据里有（cites），从那里倒着数就行，不用读正文。纯函数，不依赖界面。
 *
 * 数的是有几篇文章引用了它，不是引了几处：一篇里引了好几次，也算一次。
 * 回收站里的文章不算，和别处的篇数、字数一样：还原之前，就当它们已经删掉了。
 */

import { stampYear } from '../../shared/time';
import type { ArticleMeta } from '../../shared/types';
import { sortArticles } from './derive';

/** 引用了 id 这篇的文章，固有时间新的在前。 */
export function citingOf(articles: Iterable<ArticleMeta>, id: string): ArticleMeta[] {
  return sortArticles([...articles].filter((a) => a.deletedAt === null && a.cites.includes(id)), 'inherent', true);
}

/** 每篇文章各被几篇文章引用；没有被引用的不在里面。 */
export function citedCounts(articles: Iterable<ArticleMeta>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of articles) {
    if (a.deletedAt === null) for (const id of a.cites) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export interface YearCited {
  year: number;
  count: number;
}

/** 中间空着的年份超过这么多，就不一年一年地列了。 */
const MAX_GAP = 12;

/**
 * 每年有几篇文章引用了它，按引用它的文章（citing）的固有时间，从最早的一年到今年。
 * 一篇都没有的年份也在内，图上才看得出隔了多久；空得太久的，那一截只是一个 null。
 */
export function citedByYear(citing: readonly ArticleMeta[], thisYear: number): (YearCited | null)[] {
  const counts = new Map([[thisYear, 0]]);
  for (const a of citing) {
    const year = Number(stampYear(a.inherent));
    counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  const out: (YearCited | null)[] = [];
  let next = Number.POSITIVE_INFINITY;
  for (const [year, count] of [...counts].sort(([a], [b]) => a - b)) {
    if (year - next > MAX_GAP) out.push(null);
    else for (; next < year; next++) out.push({ year: next, count: 0 });
    out.push({ year, count });
    next = year + 1;
  }
  return out;
}

export interface RankedEntry {
  meta: ArticleMeta;
  /** 被几篇文章引用。 */
  count: number;
  /** 第几名；一样多的名次相同，后面的照样往下数（1、2、2、4）。 */
  rank: number;
}

/** 被引用过的文章，多的在前；一样多的，固有时间新的在前。 */
export function rankCited(articles: ReadonlyMap<string, ArticleMeta>): RankedEntry[] {
  const counts = citedCounts(articles.values());
  const cited = [...articles.values()].filter((a) => a.deletedAt === null && counts.has(a.id));
  const out = sortArticles(cited, 'inherent', true)
    .map((meta) => ({ meta, count: counts.get(meta.id)!, rank: 0 }))
    .sort((a, b) => b.count - a.count);
  out.forEach((x, i) => (x.rank = out[i - 1]?.count === x.count ? out[i - 1]!.rank : i + 1));
  return out;
}
