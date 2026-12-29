/**
 * 选日期、选时间时弹出来的框：日历，和几点几分。
 *
 * 输入框用浏览器自带的（type 是 date、time、datetime-local）：年月日一段一段地打，写法跟着界面语言。
 * 可是浏览器给它配的日历是另外一个小窗口，直角，样式表管不到，和软件里别的菜单不像一家的。
 * 所以浏览器的图标不显示（见样式表的 .date-field），换上这里的图标，点开的框就是一个菜单（.menu）；
 * 原来能打开它的几个键（空格、F4、⌥↓）也接过来。
 *
 * 焦点一直留在输入框里。在框里点了什么，马上填进输入框，和自己打的一样（发一个 input 事件）；自己打了什么，框里也跟着变。
 * 框开着的时候，方向键在日历上按天、按星期走，Page Up、Page Down 按月走（按住 ⇧ 按年走）；
 * 回车、Esc 只收起这个框，外面的浮层、对话框还开着。点了别处、焦点去了别处，也收起。
 *
 * 框在页面的最顶层，编辑区、对话框都裁不掉它；它跟着输入框走，位置由样式表定。
 */

import { onLangChange, t } from '../../shared/i18n';
import { addDays, addMonths, formatStampDate, monthGrid, stampDay, stampMonth, toLocalStamp } from '../../shared/time';
import { setFieldValue } from './fieldHistory';
import { imeKey } from './ime';

/** 日历的三种页面：一格是一天、一个月、一年。点上面的标题，往大一级走。 */
type View = 'days' | 'months' | 'years';

interface Page {
  title: string;
  /** 往前、往后翻一页，走几个月。 */
  turn: number;
  /** 一格一格是哪些日子；一个月、一年用它里面的一天代表。null 的空着。 */
  dates: (string | null)[];
  /** 一格算 'YYYY-MM-DD' 的头几位。 */
  length: number;
  text: (date: string) => string;
  pick: (date: string) => void;
}

/** 图标的线条，和界面上别的图标（lucide）是同一套。 */
const ICONS = {
  calendar: 'M8 2v3M16 2v3M3 9h18M8 13h.01M12 13h.01M16 13h.01M8 17h.01M12 17h.01M16 17h.01M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
  clock: 'M12 6v6l4 2M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20z',
  previous: 'm15 18-6-6 6-6',
  next: 'm9 18 6-6-6-6',
};

function icon(name: keyof typeof ICONS): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function make(className: string, ...children: Node[]): HTMLElement {
  const el = document.createElement('div');
  el.className = className;
  el.append(...children);
  return el;
}

/** 一列上面的小字：周几、时、分。 */
function label(text: string): HTMLElement {
  const el = make('date-label');
  el.textContent = text;
  return el;
}

/** 框里的按钮都不接 Tab：焦点一直在输入框里。 */
function button(className: string, testId: string, content: Node | string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.tabIndex = -1;
  el.className = className;
  el.dataset.testid = testId;
  el.append(content);
  el.addEventListener('click', onClick);
  return el;
}

function choose(cell: HTMLElement, on: boolean): void {
  cell.classList.toggle('on', on);
  cell.ariaPressed = String(on);
}

/** 双击一天的时候，第一下已经选好、收起了框，第二下会落在底下的东西上（比如对话框的“取消”）：不算。 */
function ignoreSecondClick(): void {
  const waiting = new AbortController();
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'] as const) {
    const listener = (e: MouseEvent): void => {
      if (e.detail > 1) {
        e.preventDefault();
        e.stopPropagation();
      } else if (type === 'mousedown') waiting.abort(); // 另外点的一下
    };
    window.addEventListener(type, listener, { capture: true, signal: waiting.signal });
  }
}

/** 打开 input 的框，放进 field 里。返回：收起它。 */
function openPicker(input: HTMLInputElement, field: HTMLElement, onClose: () => void): () => void {
  const hasDate = input.type !== 'time';
  const hasTime = input.type !== 'date';
  const now = toLocalStamp(Date.now());
  const today = stampDay(now);
  /** 最近一次填全的时候是什么；还没有填全过，日期从今天算起，时间从现在这个钟头的整点算起。 */
  const last = { day: today, clock: `${now.slice(11, 13)}:00` };

  /** 输入框里现在填着什么；没有填全，两样都是空的。 */
  const filled = (): typeof last => {
    const { value } = input;
    return { day: hasDate ? value.slice(0, 10) : '', clock: value.slice(hasDate ? 11 : 0).slice(0, 5) };
  };
  const fill = (part: Partial<typeof last>): void => {
    const { day, clock } = { ...last, ...part };
    setFieldValue(input, hasDate && hasTime ? `${day}T${clock}` : hasDate ? day : clock);
  };

  // ---- 日历 ----

  const calendar = make('date-calendar');
  let view: View = 'days';
  /** 翻到了哪个月（那个月的 1 号）。 */
  let shown = '';

  const show = (next: View, month: string | null): void => {
    if (!month) return; // 公元 1 年之前、9999 年之后
    view = next;
    shown = month;
    drawCalendar();
  };

  const drawCalendar = (): void => {
    const { time, datePicker: m } = t();
    const [year, month] = shown.split('-').map(Number) as [number, number];
    const firstYear = year - ((year - 1) % 12);
    const twelve = (months: (i: number) => number): (string | null)[] => Array.from({ length: 12 }, (_, i) => addMonths(shown, months(i)));

    const pages: Record<View, Page> = {
      days: {
        title: time.yearMonth(year, month),
        turn: 1,
        dates: monthGrid(stampMonth(shown), time.weekStart),
        length: 10,
        text: (date) => String(Number(date.slice(8))),
        pick: pickDay,
      },
      months: {
        title: time.year(year),
        turn: 12,
        dates: twelve((i) => i + 1 - month),
        length: 7,
        text: (date) => time.monthShort(Number(date.slice(5, 7))),
        pick: (date) => show('days', date),
      },
      years: {
        title: time.range(time.year(firstYear), time.year(firstYear + 11)),
        turn: 144,
        dates: twelve((i) => (firstYear + i - year) * 12),
        length: 4,
        text: (date) => time.year(Number(date.slice(0, 4))),
        pick: (date) => show('months', date),
      },
    };
    const { title, turn, dates, length, text, pick } = pages[view];

    const arrow = (to: 'previous' | 'next'): HTMLElement => {
      const el = button('icon-btn subtle', `date-${to}`, icon(to), () => show(view, addMonths(shown, to === 'next' ? turn : -turn)));
      el.title = m[to][view];
      return el;
    };
    const heading = button('date-title', 'date-title', title, () => show(view === 'days' ? 'months' : 'years', shown));
    if (view === 'years') heading.disabled = true;
    else heading.title = m.up[view];

    const weekdays = view === 'days' ? time.weekdays.map((_, i) => label(time.weekdays[(i + time.weekStart) % 7]!)) : [];
    const cells = dates.map((date) => {
      if (!date) return make('');
      const same = (other: string): boolean => date.slice(0, length) === other.slice(0, length);
      const el = button('date-cell', `date-${date.slice(0, length)}`, text(date), () => pick(date));
      if (view === 'days') {
        el.ariaLabel = formatStampDate(`${date}T00:00:00`);
        el.classList.toggle('outside', stampMonth(date) !== stampMonth(shown));
      }
      el.classList.toggle('today', same(today));
      choose(el, same(filled().day));
      return el;
    });

    const clear = button('link', 'date-clear', m.clear, () => {
      setFieldValue(input, '');
      close();
    });
    calendar.replaceChildren(
      make('date-head', arrow('previous'), heading, arrow('next')),
      make(`date-grid ${view}`, ...weekdays, ...cells),
      make('date-foot', ...(input.required ? [] : [clear]), button('link', 'date-today', m.today, () => pickDay(today))),
    );
  };

  /** 只选日期的，选好就收起；还有时间要选的，留着。 */
  const pickDay = (day: string): void => {
    fill({ day });
    if (hasTime) return;
    close();
    ignoreSecondClick();
  };

  // ---- 几点几分 ----

  /** 一列钟点，或者一列分钟：各自上下滚。 */
  const timeColumn = (part: 'hour' | 'minute'): { el: HTMLElement; draw: () => void } => {
    const at = part === 'hour' ? 0 : 3; // 在 'HH:mm' 里从第几个字起
    const cells = Array.from({ length: part === 'hour' ? 24 : 60 }, (_, n) => {
      const text = String(n).padStart(2, '0');
      return button('date-cell', `${part}-${text}`, text, () => fill({ clock: last.clock.slice(0, at) + text + last.clock.slice(at + 2) }));
    });
    const head = label('');
    const list = make('date-list', ...cells);
    list.tabIndex = -1; // 不写明的话，浏览器让 Tab 停在能滚动的地方
    const draw = (): void => {
      head.textContent = t().datePicker[part];
      const current = cells[Number(last.clock.slice(at, at + 2))]!;
      const set = filled().clock !== '';
      for (const cell of cells) choose(cell, set && cell === current);
      // 滚到看得见的地方；本来就看得见的不动，不然刚点过的那一格会从鼠标底下跑开
      const { offsetTop: top, offsetHeight: height } = current;
      if (top < list.scrollTop || top + height > list.scrollTop + list.clientHeight) list.scrollTop = top - (list.clientHeight - height) / 2;
    };
    return { el: make('date-column', head, list), draw };
  };
  const times = hasTime ? [timeColumn('hour'), timeColumn('minute')] : [];

  // ---- 整个框 ----

  const pop = make('menu date-picker', ...(hasDate ? [calendar] : []), ...(hasTime ? [make('date-times', ...times.map((column) => column.el))] : []));
  pop.dataset.testid = 'date-picker';
  pop.popover = 'manual';
  // 按下鼠标不抢走输入框的焦点；聊天记录里的，点右键也不是在点正文
  for (const type of ['mousedown', 'contextmenu']) pop.addEventListener(type, (e) => e.preventDefault());

  const draw = (): void => {
    if (hasDate) drawCalendar();
    for (const column of times) column.draw();
  };
  /** 输入框里填的变了（自己打的，或者在这里点的）：日历翻到那个月。 */
  const follow = (): void => {
    const { day, clock } = filled();
    if (day) last.day = day;
    if (clock) last.clock = clock;
    view = 'days';
    shown = `${stampMonth(last.day)}-01`;
    draw();
  };

  const onKey = (e: KeyboardEvent): void => {
    if (document.activeElement !== input) return close(); // 输入框不在了（比如撤销，把那条消息撤掉了）
    if (imeKey(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const months = { PageUp: -1, PageDown: 1 }[e.key];
    if (e.key === 'Enter' || e.key === 'Escape') close();
    else if (hasDate && (days || months)) {
      const day = days ? addDays(last.day, days) : addMonths(last.day, months! * (e.shiftKey ? 12 : 1));
      if (day) fill({ day });
    } else return; // 别的键照旧是输入框的
    e.preventDefault();
    e.stopPropagation();
  };

  const listening = new AbortController();
  const { signal } = listening;
  const offLang = onLangChange(draw);
  const close = (): void => {
    listening.abort();
    offLang();
    pop.remove();
    onClose();
  };
  // 登记在最外面一层的捕获阶段：外面的浮层、对话框也在等 Esc，要赶在它们前面
  window.addEventListener('keydown', onKey, { capture: true, signal });
  window.addEventListener('mousedown', (e) => field.contains(e.target as Node) || close(), { capture: true, signal });
  input.addEventListener('input', follow, { signal });
  // 只是切到了别的软件，焦点还记在输入框上：不收起
  input.addEventListener('blur', () => document.activeElement === input || close(), { signal });

  field.append(pop);
  pop.showPopover();
  follow();
  return close;
}

/**
 * 给日期、时间输入框装上图标和点开的框，都放在包着它的那一层（.date-field）里。返回：拆掉。
 * 可以空着的，日历上有“清除”；不能空着的，输入框写明 required。
 */
export function addDatePicker(input: HTMLInputElement): () => void {
  const field = input.parentElement!;
  let close: (() => void) | null = null;
  const toggle = (): void => {
    if (close) return close();
    input.focus();
    close = openPicker(input, field, () => (close = null));
  };

  const type = input.type as 'date' | 'time' | 'datetime-local';
  const opener = button('icon-btn subtle date-open', `${input.dataset.testid}-open`, icon(type === 'time' ? 'clock' : 'calendar'), toggle);
  opener.addEventListener('mousedown', (e) => e.preventDefault());
  const name = (): void => {
    opener.title = t().datePicker.open[type];
  };
  name();
  opener.addEventListener('mouseenter', name); // 装上以后可能换过语言
  const onKey = (e: KeyboardEvent): void => {
    if (imeKey(e) || !(e.key === ' ' || e.key === 'F4' || (e.key === 'ArrowDown' && e.altKey))) return;
    e.preventDefault(); // 不然打开的是浏览器自带的那个
    toggle();
  };
  input.addEventListener('keydown', onKey);
  field.append(opener);
  return () => {
    close?.();
    input.removeEventListener('keydown', onKey);
    opener.remove();
  };
}
