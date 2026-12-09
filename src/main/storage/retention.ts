/**
 * 历史版本的保留策略。
 *
 * 每次保存，凡是标题或正文有变化的文章，都会把“保存前的那一版”存成一个历史版本。
 * 为了不让文件无限膨胀，较旧的版本会逐渐稀疏（和 macOS 时间机器的思路一样）：
 *
 *   - 最近 24 小时内的版本：全部保留；
 *   - 24 小时 ~ 30 天：每个整点小时只保留最后一个；
 *   - 30 天以前：每个自然日只保留最后一个。
 *
 * 注意被稀疏掉的只是“可恢复的完整内容”；历次修改的时间记录是完整保留的。
 */

export const HOUR_MS = 3600_000;
export const DAY_MS = 24 * HOUR_MS;
export const KEEP_ALL_WINDOW = DAY_MS;
export const KEEP_HOURLY_WINDOW = 30 * DAY_MS;

interface Timed {
  readonly t: number;
}

function hourBucket(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
}

function dayBucket(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * 输入按时间从旧到新排列；返回保留下来的版本（同样从旧到新）。
 * 如果没有任何版本被去掉，返回的就是传入的同一个数组对象。
 */
export function thinVersions<T extends Timed>(versions: readonly T[], now: number): readonly T[] {
  if (versions.length <= 1) return versions;
  const kept: T[] = [];
  let lastBucket = '';
  for (let i = versions.length - 1; i >= 0; i--) {
    const v = versions[i]!;
    const age = now - v.t;
    let bucket: string;
    if (age <= KEEP_ALL_WINDOW) bucket = `a${i}`;
    else if (age <= KEEP_HOURLY_WINDOW) bucket = `h${hourBucket(v.t)}`;
    else bucket = `d${dayBucket(v.t)}`;
    if (bucket !== lastBucket) {
      kept.push(v);
      lastBucket = bucket;
    }
  }
  if (kept.length === versions.length) return versions;
  kept.reverse();
  return kept;
}
