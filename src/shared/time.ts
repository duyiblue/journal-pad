/**
 * “固有时间”（inherent time）用不带时区的本地墙上时间表示：'YYYY-MM-DDTHH:mm:ss'。
 *
 * 它回答的是“这篇文章写的是哪一天、哪一刻”，而不是某个物理瞬间，
 * 所以换时区、换电脑都不应该让它变成另一天。字符串按字典序比较即为时间先后。
 */

import { t } from './i18n';

const STAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** 物理时间（epoch 毫秒）→ 当前时区下的墙上时间戳。主进程里用它之前要先 refreshTimeZone()（见 main/timeZone.ts）。 */
export function toLocalStamp(ms: number): string {
  const d = new Date(ms);
  return (
    `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

export interface StampParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function parseStamp(stamp: string): StampParts | null {
  const m = STAMP_RE.exec(stamp);
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (year < 1 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return null;
  if (day > daysInMonth(year, month)) return null;
  return { year, month, day, hour, minute, second };
}

export function isValidStamp(stamp: unknown): stamp is string {
  return typeof stamp === 'string' && parseStamp(stamp) !== null;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function makeStamp(p: StampParts): string {
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/** 'YYYY-MM-DD' */
export function stampDay(stamp: string): string {
  return stamp.slice(0, 10);
}

/** 'YYYY-MM' */
export function stampMonth(stamp: string): string {
  return stamp.slice(0, 7);
}

/** 'YYYY' */
export function stampYear(stamp: string): string {
  return stamp.slice(0, 4);
}

/** 某一天是星期几（与时区无关）：0 是周日，6 是周六。 */
export function weekdayOf(year: number, month: number, day: number): number {
  const d = new Date(Date.UTC(2000, 0, 1));
  d.setUTCFullYear(year, month - 1, day);
  return d.getUTCDay();
}

/** 把一天（'YYYY-MM-DD'）拆成年、月、日。 */
function dayParts(day: string): [year: number, month: number, day: number] {
  return day.split('-').map(Number) as [number, number, number];
}

/** 'YYYY-MM-DD'；不在公元 1 年到 9999 年之间就是 null。 */
function makeDay(year: number, month: number, day: number): string | null {
  return year < 1 || year > 9999 ? null : `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** 一天往后数 n 天；n 是负数就往前数。 */
export function addDays(from: string, n: number): string | null {
  const [year, month, day] = dayParts(from);
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day + n);
  return makeDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** 一天往后数 n 个月；那个月没有这一天的，是它的最后一天。 */
export function addMonths(from: string, n: number): string | null {
  const [y, m, day] = dayParts(from);
  const months = y * 12 + m - 1 + n;
  const year = Math.floor(months / 12);
  const month = months - year * 12 + 1;
  return makeDay(year, month, Math.min(day, daysInMonth(year, month)));
}

/** 一个月（'YYYY-MM'）的日历：六个星期，头尾是前后两个月的日子。weekStart：一星期从周几排起，0 是周日。 */
export function monthGrid(month: string, weekStart: number): (string | null)[] {
  const first = `${month}-01`;
  const [y, m] = dayParts(first);
  const before = (weekdayOf(y, m, 1) - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => addDays(first, i - before));
}

/** 从一天到另一天隔了多久：满一个月的写成几年几个月，不满的写成几天。 */
export interface Elapsed {
  years: number;
  months: number;
  days: number;
}

/** from 那天到 to 那天（都是墙上时间戳）隔了多久；同一天是 0 天。to 在 from 之前就是 null。 */
export function elapsed(from: string, to: string): Elapsed | null {
  const a = parseStamp(from);
  const b = parseStamp(to);
  if (!a || !b || stampDay(to) < stampDay(from)) return null;
  const months = (b.year - a.year) * 12 + b.month - a.month - (b.day < a.day ? 1 : 0);
  if (months > 0) return { years: Math.floor(months / 12), months: months % 12, days: 0 };
  const dayNumber = (p: StampParts): number => new Date(0).setUTCFullYear(p.year, p.month - 1, p.day) / 86_400_000;
  return { years: 0, months: 0, days: dayNumber(b) - dayNumber(a) };
}

/** 墙上时间戳对应的星期，用当前界面语言的写法（“周二”/“Tue”）。 */
export function stampWeekday(stamp: string): string {
  const p = parseStamp(stamp);
  return p ? (t().time.weekdays[weekdayOf(p.year, p.month, p.day)] ?? '') : '';
}

/** 2026年12月8日 周二 / Tue, Dec 8, 2026（当前界面语言） */
export function formatStampDate(stamp: string, withWeekday = true): string {
  const p = parseStamp(stamp);
  if (!p) return stamp;
  return t().time.date(p.year, p.month, p.day, withWeekday ? stampWeekday(stamp) : null);
}

/** 2026年12月8日 周二 21:30 / Tue, Dec 8, 2026 21:30（当前界面语言） */
export function formatStamp(stamp: string, withWeekday = true): string {
  return `${formatStampDate(stamp, withWeekday)} ${stamp.slice(11, 16)}`;
}

/** 2026-12-08 21:30 */
export function formatStampCompact(stamp: string, withTime = true): string {
  const p = parseStamp(stamp);
  if (!p) return stamp;
  const date = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
  return withTime ? `${date} ${pad(p.hour)}:${pad(p.minute)}` : date;
}

/** 物理时间 → '2026-12-08 21:30:05'（本地时区） */
export function formatInstant(ms: number, withSeconds = false): string {
  const s = toLocalStamp(ms);
  return `${s.slice(0, 10)} ${s.slice(11, withSeconds ? 19 : 16)}`;
}

/** <input type="datetime-local"> 的值（'YYYY-MM-DDTHH:mm'）与时间戳互转。 */
export function stampToInputValue(stamp: string): string {
  return stamp.slice(0, 16);
}

export function inputValueToStamp(value: string, keepSecondsFrom?: string): string | null {
  const m = /^(\d{4,})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!m) return null;
  if (m[1]!.length !== 4) return null;
  // 只改到分钟时，如果日期和分钟都没变，保留原来的秒，避免无意义的改动。
  let seconds = m[6] ?? '00';
  if (!m[6] && keepSecondsFrom && keepSecondsFrom.slice(0, 16) === value.slice(0, 16)) {
    seconds = keepSecondsFrom.slice(17, 19);
  }
  const stamp = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${seconds}`;
  return parseStamp(stamp) ? stamp : null;
}
