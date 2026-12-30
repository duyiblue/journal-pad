/**
 * 从一张聊天截图里分出一条条消息：哪几行字是同一条，是谁说的，什么时候说的。
 *
 * 字和字的位置是系统认出来的（见 main/app/ocr.ts），认字之外的都在这里，靠的是截图的样子，不认是哪个聊天软件：
 *   - 消息都写在气泡里。从一行字的旁边开始，把同样底色的地方连成一片（Grid.flood），这一片是个方块、又不占满整个宽度，就是气泡；
 *     同一个气泡里的几行是一条消息。写在页面上的（撤回的提示、群里的名字……）、写在输入框和键盘上的，不是消息。
 *   - 对方的气泡靠左，我的靠右；很宽的一条两边差不多，就看它和哪一边的气泡对得齐，再不行看底色。
 *   - 居中写着、能读成时间的一行，是标给下面那一条的（stampOf）。最上面居中的那一行是对方的名字。
 * 拿不准的都留着，标上记号请用户自己看：样子和别的消息不一样的（doubtful），只截到一半的（cut），里面有表情的（emoji），
 * 有气泡、却没认出字的（空着）。
 *
 * 这里只有计算，不碰图片文件和界面：读图片见 readShot.ts，核对的对话框见 components/ChatShotDialog.tsx。
 */

import { addDays, inputValueToStamp, stampYear, weekdayOf } from '../../shared/time';
import type { ChatSide, TextLine } from '../../shared/types';
import type { ChatLine } from './editor/chat';

/**
 * 一张图片的像素（和浏览器的 ImageData 一样，一个像素四个字节）。
 * 这里看的都是大块的颜色，所以给的是缩小了的图，横着大约四百格（见 readShot.ts）；下面说的“格”就是它的一个像素。
 */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** 图上的一块地方：都是占整张图的几分之几，从左上角算起。 */
export type ShotBox = Omit<TextLine, 'text'>;

export interface ShotMessage {
  side: ChatSide;
  /** 空的：有气泡，没认出字。 */
  text: string;
  /** 标在它上面的时间，照截图上写的（“昨天 08:05”）；没有就是 null。 */
  label: string | null;
  /** 气泡的样子和别的消息不一样：可能是引用、语音、卡片，不是一条消息。 */
  doubtful: boolean;
  /** 只截到了一半：被标题栏、输入框或者截图的边挡住了一截，字可能少了几行，也可能是乱的。 */
  cut: boolean;
  /** 里面有表情（或者小图）：认不出来，可能认成了一个不相干的字。 */
  emoji: boolean;
  box: ShotBox;
}

export interface Shot {
  /** 对方的名字；没认出来是空的。 */
  name: string;
  messages: ShotMessage[];
  /** 写在最后一条消息下面的时间：是标给下一张截图里第一条的。 */
  tail: string | null;
}

// ---------------------------------------------------------------------------
// 看截图上的哪一栏，很长的从哪里切开
// ---------------------------------------------------------------------------

/**
 * 截了整个窗口的，旁边还有一列聊天的名单，窗口外面还有阴影：从上到下笔直的分界把图分成几栏，返回最宽的一栏从哪里到哪里，聊天就在那里面。
 * 认字、分句都只看这一栏。手机上没有这样的分界，就是整个宽度。
 */
export function chatColumn({ width, height, data }: Pixels): [left: number, right: number] {
  /** 第 x 列的左边是不是一条分界：一行行看下来，几乎每一行的颜色都在这里变了一下（一个挨一个的头像，中间总有空隙）。 */
  const divides = (x: number): boolean => {
    let [first, last, changes] = [-1, -1, 0];
    for (let y = 0; y < height; y++) {
      if (differ(data, y * width + x, data, y * width + x - 1) < SMOOTH) continue;
      if (first < 0) first = y;
      last = y;
      changes++;
    }
    return last - first > height * 0.6 && changes > (last - first) * 0.9;
  };
  let best: [number, number] = [0, 0];
  let from = 0;
  for (let x = 1; x <= width; x++) {
    if (x < width && !divides(x)) continue;
    if (x - from > best[1] - best[0]) best = [from, x];
    from = x;
  }
  return best;
}

/** 一段最多有宽的几倍高。整张很长的图一次认，会先被缩小，字就小得认不出来了。 */
const PIECE = 2.2;

/** 把一张图从上到下切成几段来认：返回每一刀的位置，头尾是 0 和图的高。切在尽量空的一行上，不把字切成两半。 */
export function cutRows({ width, height, data }: Pixels): number[] {
  const cuts = [0];
  const most = Math.round(width * PIECE);
  /** 这一行从左到右颜色变了几次。 */
  const busy = (y: number): number => {
    let changes = 0;
    for (let cell = y * width + 1; cell < (y + 1) * width; cell++) if (differ(data, cell, data, cell - 1) > 12) changes++;
    return changes;
  };
  for (let top = 0; height - top > most * 1.3; cuts.push(top)) {
    let best = top + most;
    let least = Infinity;
    for (let y = top + most; y > top + most * 0.4 && least > 0; y--) {
      const n = busy(y);
      if (n < least) [best, least] = [y, n];
    }
    top = best;
  }
  return [...cuts, height];
}

// ---------------------------------------------------------------------------
// 同样底色的一片
// ---------------------------------------------------------------------------

/** 两种颜色差多少还算同一种（三个分量的差加在一起）：压缩过的截图上，同一片底色也不是完全一样。 */
const SAME = 20;
/** 挨着的两格差得比这还少，就是慢慢变过去的同一片（iMessage 的蓝色气泡、渐变的背景）。 */
const SMOOTH = 6;

type Rgb = ArrayLike<number>;

/** a 的第 i 格和 b 的第 j 格，颜色差多少。 */
function differ(a: Rgb, i: number, b: Rgb, j: number): number {
  return Math.abs(a[i * 4]! - b[j * 4]!) + Math.abs(a[i * 4 + 1]! - b[j * 4 + 1]!) + Math.abs(a[i * 4 + 2]! - b[j * 4 + 2]!);
}

const alike = (a: Rgb, b: Rgb): boolean => differ(a, 0, b, 0) < SAME;

/** 色相，0 到 360 度；灰的、很淡的颜色没有，是 null。 */
function hueOf(r: number, g: number, b: number): number | null {
  const max = Math.max(r, g, b);
  const range = max - Math.min(r, g, b);
  if (range < 70) return null;
  const sixth = max === r ? (g - b) / range : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return (sixth * 60 + 360) % 360;
}

/** 两种底色像不像同一个人的气泡：深浅可以不一样（iMessage 的蓝色从上到下慢慢变深），色相要一样。 */
function akin(a: Rgb, b: Rgb): boolean {
  const [x, y] = [a, b].map((c) => hueOf(c[0]!, c[1]!, c[2]!));
  return x != null && y != null ? turn(x, y) < 15 : differ(a, 0, b, 0) < SAME * 1.5;
}

/** 两个色相在色环上隔着多少度。 */
const turn = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

/** 连成一片的同一种颜色。x1、y1 是最后一格的后面；size 是有多少格。 */
interface Area {
  id: number;
  color: Rgb;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  size: number;
}

class Grid {
  readonly w: number;
  readonly h: number;
  private readonly data: Uint8ClampedArray;
  /** 每一格属于哪一片（areas 里的第几个，从 1 数起）；0 是还没看过。 */
  private readonly owner: Int32Array;
  private readonly areas: Area[] = [];

  constructor({ width, height, data }: Pixels) {
    this.w = width;
    this.h = height;
    this.data = data;
    this.owner = new Int32Array(width * height);
  }

  private color(cell: number): Rgb {
    return this.data.subarray(cell * 4, cell * 4 + 4);
  }

  private like(cell: number, color: Rgb): boolean {
    return differ(this.data, cell, color, 0) < SAME;
  }

  /** 从这几格开始，把连着的、同样颜色的地方都算进来。它们大多已经属于某一片的，就是那一片（气泡边上过渡的颜色，两片都像）。 */
  private flood(seeds: readonly number[], color: Rgb): Area {
    const { w, h, owner } = this;
    const known = middle(seeds.map((cell) => owner[cell]!));
    if (known) return this.areas[known - 1]!;
    const id = this.areas.length + 1;
    const area: Area = { id, color, x0: w, y0: h, x1: 0, y1: 0, size: 0 };
    this.areas.push(area);
    const queue: number[] = [];
    const visit = (cell: number, from: number): void => {
      if (owner[cell] || !(this.like(cell, color) || differ(this.data, cell, this.data, from) < SMOOTH)) return;
      owner[cell] = id;
      queue.push(cell);
    };
    for (const cell of seeds) visit(cell, cell);
    for (let cell = queue.pop(); cell !== undefined; cell = queue.pop()) {
      const x = cell % w;
      const y = (cell - x) / w;
      area.size++;
      if (x < area.x0) area.x0 = x;
      if (x >= area.x1) area.x1 = x + 1;
      if (y < area.y0) area.y0 = y;
      if (y >= area.y1) area.y1 = y + 1;
      if (x > 0) visit(cell - 1, cell);
      if (x < w - 1) visit(cell + 1, cell);
      if (y > 0) visit(cell - w, cell);
      if (y < h - 1) visit(cell + w, cell);
    }
    return area;
  }

  /** 一行字写在哪一片上：看它四周一圈，最多的是什么颜色。 */
  under({ x, y, w, h }: ShotBox): Area {
    const pad = Math.max(1, Math.round(h * this.h * 0.15));
    const x0 = clamp(Math.floor(x * this.w) - pad, 0, this.w - 1);
    const x1 = clamp(Math.ceil((x + w) * this.w) + pad, 0, this.w - 1);
    const y0 = clamp(Math.floor(y * this.h) - pad, 0, this.h - 1);
    const y1 = clamp(Math.ceil((y + h) * this.h) + pad, 0, this.h - 1);
    const ring: number[] = [];
    for (let i = x0; i <= x1; i++) ring.push(y0 * this.w + i, y1 * this.w + i);
    for (let i = y0; i <= y1; i++) ring.push(i * this.w + x0, i * this.w + x1);
    const bins = new Map<number, number[]>();
    for (const cell of ring) {
      const [r, g, b] = this.data.subarray(cell * 4) as unknown as [number, number, number];
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      const bin = bins.get(key);
      if (bin) bin.push(cell);
      else bins.set(key, [cell]);
    }
    const most = [...bins.values()].reduce((a, b) => (b.length > a.length ? b : a));
    const color = this.color(most[most.length >> 1]!);
    return this.flood(
      ring.filter((cell) => this.like(cell, color)),
      color,
    );
  }

  /** 一个方块下面垫着的是哪一片：四面里至少有三面挨着它。各面不一样（背景是照片、花纹）就是 null。 */
  beneath({ x0, y0, x1, y1 }: Area): Area | null {
    // 边上几格可能是过渡的颜色，再远又到了旁边的头像、上下的气泡：看几格之内最大的那一片
    const reach = Math.max(2, Math.round(this.w * 0.016));
    const beyond = (at: (d: number) => [number, number]): Area | null => {
      let best: Area | null = null;
      for (let d = 1; d <= reach; d++) {
        const [x, y] = at(d);
        if (x < 0 || x >= this.w || y < 0 || y >= this.h) break;
        const cell = y * this.w + x;
        const area = this.flood([cell], this.color(cell));
        if (!best || area.size > best.size) best = area;
      }
      return best;
    };
    const [cx, cy] = [(x0 + x1) >> 1, (y0 + y1) >> 1];
    const sides = [beyond((d) => [x0 - d, cy]), beyond((d) => [x1 - 1 + d, cy]), beyond((d) => [cx, y0 - d]), beyond((d) => [cx, y1 - 1 + d])];
    return sides.find((a) => a && sides.filter((b) => b === a).length >= 3) ?? null;
  }

  /** 图上所有是这种颜色的一片片。 */
  allOf(color: Rgb): Area[] {
    for (let cell = 0; cell < this.owner.length; cell++) if (!this.owner[cell] && this.like(cell, color)) this.flood([cell], color);
    return this.areas.filter((a) => alike(a.color, color));
  }

  /** 是不是一个方块：四条边都差不多是直的（圆角、朝着说话人的小尖角不要紧）。照片、花纹里连成的一片不是。 */
  boxy({ id, x0, y0, x1, y1 }: Area): boolean {
    const slack = Math.max(2, Math.round(this.w * 0.03));
    /** 沿着一条边走，大多往里走不了几格就碰到这一片。 */
    const straight = (length: number, depth: number, at: (along: number, inward: number) => number): boolean => {
      const most = Math.min(slack, depth);
      let met = 0;
      for (let i = 0; i < length; i++) {
        let d = 0;
        while (d < most && this.owner[at(i, d)] !== id) d++;
        if (d < most) met++;
      }
      return met >= length * 0.6;
    };
    const [w, h] = [x1 - x0, y1 - y0];
    return (
      straight(h, w, (i, d) => (y0 + i) * this.w + x0 + d) &&
      straight(h, w, (i, d) => (y0 + i) * this.w + x1 - 1 - d) &&
      straight(w, h, (i, d) => (y0 + d) * this.w + x0 + i) &&
      straight(w, h, (i, d) => (y1 - 1 - d) * this.w + x0 + i)
    );
  }

  /** 一个气泡最上面、最下面的一排，各比中间窄多少格：有圆角的窄几格，被切掉了一截的一样宽。 */
  corners({ id, x0, y0, x1, y1 }: Area): [top: number, bottom: number] {
    /** 这一行从最左到最右有多宽。 */
    const width = (y: number): number => {
      let [a, b] = [x0, x1 - 1];
      while (a < b && this.owner[y * this.w + a] !== id) a++;
      while (b > a && this.owner[y * this.w + b] !== id) b--;
      return b - a + 1;
    };
    const body = middle(Array.from({ length: y1 - y0 }, (_, i) => width(y0 + i)));
    return [body - width(y0), body - width(y1 - 1)];
  }

  /** 一个气泡里（左右各让开 inset 格）有多少格是鲜艳的、又不是它自己的底色：表情、小图。黑的白的字不是，蓝色的链接也不算。 */
  vivid({ x0, y0, x1, y1, color }: Area, inset: number): number {
    const own = hueOf(color[0]!, color[1]!, color[2]!);
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0 + inset; x < x1 - inset; x++) {
        const at = (y * this.w + x) * 4;
        const hue = hueOf(this.data[at]!, this.data[at + 1]!, this.data[at + 2]!);
        if (hue === null || (hue > 180 && hue < 260)) continue;
        if (own === null || turn(hue, own) > 25) n++;
      }
    }
    return n;
  }
}

/** 从小到大排在正中间的那个数；一个都没有是 0。 */
function middle(numbers: readonly number[]): number {
  return [...numbers].sort((a, b) => a - b)[numbers.length >> 1] ?? 0;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}

// ---------------------------------------------------------------------------
// 分出一条条消息
// ---------------------------------------------------------------------------

/** 语音消息：只写着几秒（5″），旁边是小喇叭。 */
const VOICE = /^[^\p{L}\p{N}]*\d{1,2}\s*["'“”‘’′″]{1,2}[^\p{L}\p{N}]*$/u;
/** 正在输入的时候，这句话写在名字的地方。 */
const TYPING = /正在输入|正在輸入|typing/i;

/** px、lines：聊天那一栏的像素，和上面认出来的字。 */
export function readBubbles(px: Pixels, lines: readonly TextLine[]): Shot {
  const grid = new Grid(px);
  const { w, h } = grid;
  /** 从 x0 到 x1 这一截（占宽的几分之几），中点离正中间不远。 */
  const centered = (x0: number, x1: number, slack: number): boolean => Math.abs((x0 + x1) / 2 - 0.5) < slack;
  /** 一个方块，左右没有占满。 */
  const isBox = (a: Area): boolean => a.x1 - a.x0 < w * 0.92 && grid.boxy(a);
  /** 占满左右的一条。 */
  const isBand = (a: Area): boolean => a.x1 - a.x0 > w * 0.92 && grid.boxy(a);

  /** 每一片上写着哪几行字。 */
  const written = new Map<Area, TextLine[]>();
  for (const line of lines) {
    const area = grid.under(line);
    written.set(area, [...(written.get(area) ?? []), line]);
  }
  const boxes = [...written.keys()].filter(isBox);

  // 聊天的页面：垫在这些方块下面的、最大的一片；背景是照片、花纹的，找不到这样一片。键盘下面也垫着一大片，不过上面还有别的方块
  const page = boxes
    .map((a) => grid.beneath(a))
    .filter((a) => a !== null)
    .filter((a) => a.size > w * h * 0.15 && !(a.y1 > h - 3 && boxes.some((b) => b.y1 <= a.y0)))
    .reduce<Area | null>((a, b) => (a && a.size >= b.size ? a : b), null);

  /** 不是聊天的页面，却占满左右的一条：最上面写着名字的，下面的输入框、键盘。 */
  const isBar = (a: Area): boolean => a !== page && !(page && alike(a.color, page.color)) && (a.y1 > h - 3 || a.y1 - a.y0 < w * 0.35) && isBand(a);
  const isBubble = (a: Area): boolean => {
    if (a.x1 - a.x0 < w * 0.4 && centered(a.x0 / w, a.x1 / w, 0.05)) return false; // 居中的一小块：日期、头像
    const under = grid.beneath(a);
    return !under || !isBar(under);
  };

  const isTime = (line: TextLine): boolean => centered(line.x, line.x + line.w, 0.12) && stampOf(line.text, '2000-12-31') !== null;
  const bubbles = new Map<Area, TextLine[]>();
  /** 不在气泡里的字，和它写在哪一片上。 */
  const loose: { line: TextLine; area: Area }[] = [];
  for (const [area, on] of written) {
    if (boxes.includes(area) && isBubble(area) && !on.every(isTime)) bubbles.set(area, on);
    else loose.push(...on.map((line) => ({ line, area })));
  }
  // 和页面一个颜色、只画了一圈边的，在最下面的是输入框：它和它旁边的按钮都不是消息
  const lowest = [...bubbles.keys()].reduce<Area | null>((a, b) => (a && a.y0 > b.y0 ? a : b), null);
  const input = page && lowest && alike(lowest.color, page.color) ? lowest : null;
  if (input) bubbles.delete(input);

  /** 头像上写着字的，也像一个气泡：它挨着边，同一排里面那一侧还有一个气泡。 */
  const dropAvatars = (): void => {
    const edge = (a: Area): number => Math.min(a.x0, w - a.x1);
    const isAvatar = (a: Area, b: Area): boolean =>
      Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > Math.min(a.y1 - a.y0, b.y1 - b.y0) / 2 && (b.x0 >= a.x1 || b.x1 <= a.x0) && edge(b) > edge(a);
    const all = [...bubbles.keys()];
    for (const a of all.filter((a) => all.some((b) => isAvatar(a, b)))) {
      loose.push(...bubbles.get(a)!.map((line) => ({ line, area: a })));
      bubbles.delete(a);
    }
  };
  dropAvatars();

  /** 一行字和一个方块在同一排。 */
  const level = (line: TextLine, a: Area): boolean => a.y0 / h < line.y + line.h / 2 && line.y + line.h / 2 < a.y1 / h;
  // 头像和旁边的字有时连成一行认出来，四周大多不是气泡的颜色：有一截伸在哪个气泡里，就是那个气泡里的
  for (const { line } of loose) {
    const host = [...bubbles].find(([a]) => level(line, a) && Math.min(line.x + line.w, a.x1 / w) - Math.max(line.x, a.x0 / w) > line.w * 0.2);
    host?.[1].push(line);
  }

  const lineHeight = middle([...bubbles.values()].flat().map((l) => l.h));
  /** 一行字有几格高。 */
  const row = lineHeight * h;
  const sides = tellSides([...bubbles.keys()], w);

  // 有气泡、没认出字的：和已经认出的消息同样底色、差不多一行高的方块
  for (const color of page ? sides.colors : []) {
    if (alike(color, page!.color)) continue;
    for (const area of grid.allOf(color)) {
      const height = area.y1 - area.y0;
      if (written.has(area) || height < row * 1.3 || height > row * 4 || area.x1 - area.x0 < row * 1.3 || (input && area.y1 > input.y0)) continue;
      const under = grid.beneath(area);
      if (under && alike(under.color, page!.color) && isBox(area) && isBubble(area)) bubbles.set(area, []);
    }
  }
  dropAvatars();

  loose.sort((a, b) => a.line.y - b.line.y);
  const kept = [...bubbles.keys()].sort((a, b) => a.y0 - b.y0);
  // 手机上，不到半个屏幕宽的气泡还远没有写满（电脑上的窗口可以拉得很宽，说不准）
  const roomy = (a: Area): boolean => a.x1 - a.x0 < w * 0.5 && row > w * 0.03;
  const texts = textsOf(kept.map((a) => ({ lines: bubbles.get(a)!, roomy: roomy(a) })));
  // 名字居中写在最上面，下面垫着的那一片占满左右（头像里的字不是），字不会太小
  const top = Math.min(kept[0]?.y0 ?? h, w * 0.4) / h;
  const isTitle = ({ line: l, area }: (typeof loose)[number]): boolean =>
    l.y + l.h / 2 < top && !isTime(l) && centered(l.x, l.x + l.w, 0.15) && area.x1 - area.x0 > w * 0.92 && l.h > lineHeight * 0.6 && l.text.length <= 24 && !TYPING.test(l.text);
  const title = loose.find(isTitle)?.line;
  // 名字上面的时间是手机自己的（有的手机写在正中间）；写在气泡旁边的，是那一条的，不是标给下面的
  const times = loose.map((l) => l.line).filter((l) => isTime(l) && (!title || l.y > title.y) && !kept.some((a) => level(l, a)));

  const corners = kept.map((a) => grid.corners(a));
  const rounded = middle(corners.flat()) >= 3; // 圆角太小、看不清楚的，说不准截全了没有

  const messages = kept.map((area, i): ShotMessage => {
    const { side, usual } = sides.of(area);
    const above = kept[i - 1]?.y0 ?? -1;
    const under = grid.beneath(area);
    const quoted = under !== null && bubbles.has(under); // 套在另一个气泡里的，是引用
    const quotes = kept.filter((a) => a !== area && grid.beneath(a) === area).map((a) => a.y1); // 引用旁边常有一道彩色的线
    return {
      side,
      text: texts[i]!,
      label: times.findLast((l) => l.y * h < area.y0 && l.y * h > above)?.text ?? null,
      doubtful: !usual || quoted || VOICE.test(texts[i]!) || sizesDiffer(bubbles.get(area)!),
      cut: rounded && Math.min(...corners[i]!) <= 0,
      emoji: grid.vivid({ ...area, y0: Math.max(area.y0, ...quotes) }, Math.round(row * 0.6)) > row * row * 0.25,
      box: { x: area.x0 / w, y: area.y0 / h, w: (area.x1 - area.x0) / w, h: (area.y1 - area.y0) / h },
    };
  });
  const last = kept.at(-1)?.y0 ?? -1;
  return {
    name: title?.text.replace(/\s*[›>〉]$/u, '').trim() ?? '',
    messages,
    tail: times.findLast((l) => l.y * h > last)?.text ?? null,
  };
}

/** 一个气泡里的字有大有小：是卡片（链接、文件、转账……），不是打出来的一句话。只比较全是汉字的几行，它们一样宽。 */
function sizesDiffer(lines: readonly TextLine[]): boolean {
  const sizes = lines.filter((l) => l.text.length > 2 && [...l.text].every(isWide)).map((l) => l.w / breadth(l.text));
  return Math.min(...sizes) < Math.max(...sizes) * 0.82;
}

interface Sides {
  /** 两边的消息用的底色（同一边的可能深浅不一）。 */
  colors: Rgb[];
  /** 一个气泡是谁说的；底色是不是那一边的消息常用的。 */
  of: (area: Area) => { side: ChatSide; usual: boolean };
}

/** 哪些气泡是谁说的。width：整个有多宽。 */
function tellSides(areas: readonly Area[], width: number): Sides {
  /** 往右偏了多少：左边空出来的减去右边空出来的。 */
  const lean = ({ x0, x1 }: Area): number => (x0 - (width - x1)) / width;
  const sideOf = (n: number): ChatSide => (n < 0 ? 'them' : 'me');
  const groups: Area[][] = [];
  const groupOf = (area: Area): Area[] | undefined => groups.find((g) => g.some((a) => akin(a.color, area.color)));
  for (const area of areas) {
    const group = groupOf(area);
    if (group) group.push(area);
    else groups.push([area]);
  }
  // 明显偏向一边的，就是那一边的。它们朝着说话人的那条边是对齐的，很宽的气泡看它和哪边对得齐
  const clear = areas.filter((a) => Math.abs(lean(a)) > 0.1);
  const line = (side: ChatSide, at: (a: Area) => number): number => middle(clear.filter((a) => sideOf(lean(a)) === side).map(at)) || -width;
  const [themX, meX] = [line('them', (a) => a.x0), line('me', (a) => a.x1)];
  const tell = (area: Area): ChatSide => {
    if (Math.abs(lean(area)) > 0.1) return sideOf(lean(area));
    const [them, me] = [Math.abs(area.x0 - themX), Math.abs(area.x1 - meX)].map((d) => d < width * 0.025);
    if (them !== me) return them ? 'them' : 'me';
    return sideOf((groupOf(area) ?? [area]).reduce((sum, a) => sum + lean(a), 0));
  };
  /** 一边的消息是哪一组底色：那一边最多的一组；一样多的，是另一边用得少的那组。 */
  const main = (side: ChatSide): Area[] | undefined => {
    const score = (g: Area[]): number => {
      const here = g.filter((a) => tell(a) === side).length;
      return here && here + (here / g.length) * 0.5;
    };
    return groups.filter((g) => score(g) > 0).sort((a, b) => score(b) - score(a))[0];
  };
  const mains = { them: main('them'), me: main('me') };
  return {
    colors: [...new Set([...(mains.them ?? []), ...(mains.me ?? [])])].map((a) => a.color),
    of: (area) => {
      const side = tell(area);
      return { side, usual: groupOf(area) === mains[side] };
    },
  };
}

// ---------------------------------------------------------------------------
// 几行字接成一条消息
// ---------------------------------------------------------------------------

/** 中日韩的字、全角的标点：占一整格，它们之间换行，接起来不用加空格。 */
function isWide(char: string): boolean {
  const code = char.codePointAt(0)!;
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(char) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef);
}

/** 一段字大约有多宽：全角的算 2，别的算 1。 */
function breadth(text: string): number {
  return [...text].reduce((n, c) => n + (isWide(c) ? 2 : 1), 0) || 1;
}

/** 一行开头不能拆开的一截：一个汉字，或者一个英文单词、一串数字，连同挨着它的标点（标点不会单独留在行头、行尾）。 */
function firstPiece(text: string): string {
  const chars = [...text];
  const opening = (c: string): boolean => /[\p{Ps}\p{Pi}]/u.test(c);
  const closing = (c: string): boolean => /[\p{Pe}\p{Pf}\p{Po}]/u.test(c);
  let n = 0;
  const skip = (more: (c: string) => boolean): void => {
    while (n < chars.length && more(chars[n]!)) n++;
  };
  skip(opening);
  if (n < chars.length && isWide(chars[n]!)) n++;
  else skip((c) => c !== ' ' && !isWide(c));
  skip(closing);
  return chars.slice(0, n).join('');
}

/** 有的聊天软件把几点几分（和“已读”的勾）写在每个气泡的右下角。 */
const CORNER_CLOCK = /\s*\b\d{1,2}[:：]\d{2}(\s*[ap]m)?[\s✓✔√v/]*$/i;

/** 两截字接在一起，要空格的加上空格；在连字符后面断开的（steam-pot）不加。 */
function join(a: string, b: string): string {
  return !a || !b || isWide(a.at(-1)!) || isWide([...b][0]!) || /\S-$/.test(a) ? a + b : `${a} ${b}`;
}

/** 每个气泡里的字接成一条消息。roomy：气泡还远没有写满，里面的换行都是用户自己换的。 */
function textsOf(bubbles: readonly { lines: readonly TextLine[]; roomy: boolean }[]): string[] {
  /** 每个气泡里从上到下的一行行；认成了几截的同一行，从左到右接好。 */
  const rows = bubbles.map(({ lines }) => {
    const out: TextLine[] = [];
    for (const line of [...lines].sort((a, b) => a.y - b.y)) {
      const last = out.at(-1);
      if (last && Math.abs(last.y + last.h / 2 - line.y - line.h / 2) < Math.min(last.h, line.h) / 2) {
        const [left, right] = last.x < line.x ? [last, line] : [line, last];
        out[out.length - 1] = { ...left, text: join(left.text, right.text), w: right.x + right.w - left.x };
      } else out.push(line);
    }
    return out;
  });
  // 一行最宽能写到哪里：所有消息里最宽的那一行。写不下才换的行，接起来；还写得下就换了行的，是用户自己换的
  const widest = Math.max(0, ...rows.flat().map((l) => l.w));
  const texts = rows.map((list, at) => {
    const apart = bubbles[at]!.roomy || sizesDiffer(list);
    return list.reduce((text, line, i) => {
      const prev = list[i - 1];
      if (!prev) return line.text;
      const next = (line.w * breadth(firstPiece(line.text))) / breadth(line.text);
      return apart || prev.w + next < widest * 0.97 ? `${text}\n${line.text}` : join(text, line.text);
    }, '');
  });
  const clocked = texts.filter((text) => CORNER_CLOCK.test(text)).length;
  const corner = clocked > 1 && clocked > texts.length * 0.6;
  return texts.map((text) => (corner ? text.replace(CORNER_CLOCK, '') : text).trim());
}

// ---------------------------------------------------------------------------
// 时间
// ---------------------------------------------------------------------------

/** 从周日排起。 */
const WEEKDAYS = [/^sun|[日天]$/, /^mon|一$/, /^tue|二$/, /^wed|三$/, /^thu|四$/, /^fri|五$/, /^sat|六$/];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * 聊天软件写的时间（“21:14”“昨天 08:05”“星期三 下午3:20”“12月5日 晚上9:14”“Yesterday 6:42 PM”……）是哪一刻：墙上时间戳。
 * 说得不全的，按 day（'YYYY-MM-DD'，截图的那一天）往前推：没写日期的就是那一天，星期几是它之前最近的那个，没写年份的不会在它之后。
 * 不是时间，或者里面还有别的字，就是 null。
 */
export function stampOf(label: string, day: string): string | null {
  const plain = label.normalize('NFKC').toLowerCase().replace(/([ap])\.\s?m\b/, '$1m').replace(/\./g, ' ').trim();
  const clock = /^(.*?)(\d{1,2}):(\d{2})\s*([ap]m)?$/.exec(plain);
  if (!clock) return null;
  let rest = clock[1]!;
  /** 从剩下的字里拿走这一样，返回拿到的几截。 */
  const take = (re: RegExp): string[] | null => {
    const m = re.exec(rest);
    if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
    return m && m.slice(1);
  };
  const full = take(/(\d{4})\s*[年/-]\s*(\d{1,2})\s*[月/-]\s*(\d{1,2})\s*日?/);
  const short = full ? null : take(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  const weekday = take(/((?:星期|周|週|礼拜|禮拜)\s*[日天一二三四五六]|(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*)/)?.[0];
  const english = take(/([a-z]{3})[a-z]*\s+(\d{1,2})(?:\s*,\s*(\d{4}))?(?!\d)/);
  const ago = take(/(今天|today)|(昨天|yesterday)|(前天)/)?.findIndex(Boolean) ?? null;
  const half = clock[4] ?? take(/(凌晨|清晨|早上|上午)|(中午)|(下午|傍晚|晚上)/)?.map((m, i) => m && ['am', 'noon', 'pm'][i]).find(Boolean);
  if (rest.replace(/\bat\b|[\s,]/g, '')) return null;

  let hour = Number(clock[2]);
  if (half === 'am' && hour === 12) hour = 0;
  if ((half === 'pm' && hour < 12) || (half === 'noon' && hour < 6)) hour += 12;
  const two = (n: number | string): string => String(n).padStart(2, '0');
  const at = (date: string | null): string | null => date && inputValueToStamp(`${date}T${two(hour)}:${clock[3]}`);
  /** 没写年份的几月几日：不晚于 day 的最近一次（2 月 29 日要往前找到闰年）。 */
  const latest = (month: number | string, date: number | string): string | null => {
    for (let back = 0; back <= 8; back++) {
      const on = `${String(Number(stampYear(day)) - back).padStart(4, '0')}-${two(month)}-${two(date)}`;
      const stamp = on <= day ? at(on) : null;
      if (stamp) return stamp;
    }
    return null;
  };

  if (full) return at(`${full[0]}-${two(full[1]!)}-${two(full[2]!)}`);
  if (short) return latest(short[0]!, short[1]!);
  if (english) {
    const month = MONTHS.indexOf(english[0]!) + 1;
    return month === 0 ? null : english[2] ? at(`${english[2]}-${two(month)}-${two(english[1]!)}`) : latest(month, english[1]!);
  }
  if (ago !== null) return at(addDays(day, -ago));
  if (!weekday) return at(day);
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const back = (weekdayOf(y, m, d) - WEEKDAYS.findIndex((re) => re.test(weekday)) + 7) % 7;
  return at(addDays(day, -(back || 7)));
}

// ---------------------------------------------------------------------------
// 几张截图接起来
// ---------------------------------------------------------------------------

/** 核对的时候列出来的一条。 */
export interface ShotRow {
  id: number;
  /** 在第几张截图上（从 0 数起）。 */
  shot: number;
  /** 认出来的样子。接下一张截图时照它来对：用户改过的、去掉了的，也对得上。 */
  read: ShotMessage;
  /** 用户改成的样子；一开始和认出来的一样。 */
  side: ChatSide;
  text: string;
  /** 时间是照这几个字推算的（stampOf），截图的日期改了跟着变；用户自己改过的是 null。 */
  label: string | null;
  time: string | null;
  /** 用户去掉了：不放进正文，还留在列表里，可以放回来。 */
  removed: boolean;
}

const bare = (text: string): string => text.replace(/\s/g, '');

/** 两段字有几成一样（0 到 1）：同一条消息在两张截图里认出来的字，偶尔会差一两个。 */
function likeness(a: string, b: string): number {
  if (a === b) return 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row.push(Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return 1 - prev[b.length]! / Math.max(a.length, b.length);
}

/** 重复的那几条里，至少要有这么多字对得上，才算数：一个“嗯”可能真的说了两遍。 */
const ENOUGH = 2;

/** 两个气泡差不多一样宽，左右在同一个地方：同一个手机截的两张图上，同一条消息总是这样，哪怕只截到一半（最多差一个小尖角）。 */
const inPlace = ({ box: a }: ShotMessage, { box: b }: ShotMessage): boolean => Math.abs(a.x - b.x) < 0.02 && Math.abs(a.w - b.w) < 0.02;

/**
 * 接着往下截的几张图，前一张的末尾和后一张的开头往往重复几条。返回重复了几条。
 * 同一条消息两次认出来的字会差一两个，短的、有表情的差得更多：气泡也对得上的话，一半一样就算。
 * 挨着截图上下边的那两条（前一张的最后一条，后一张的第一条）可能只截到一半，认出来的是半截话、乱字：别的都对得上，它们只要气泡对得上。
 */
function overlapOf(before: readonly ShotMessage[], after: readonly ShotMessage[]): number {
  for (let n = Math.min(before.length, after.length); n > 0; n--) {
    let matched = 0;
    const fits = before.slice(-n).every((a, i) => {
      const b = after[i]!;
      if (a.side !== b.side) return false;
      const [x, y] = [bare(a.text), bare(b.text)];
      const [head, tail] = [i === n - 1 && x.length >= 4 && y.startsWith(x), i === 0 && y.length >= 4 && x.endsWith(y)];
      const alike = likeness(x, y);
      if (alike >= 0.8 || head || tail || (inPlace(a, b) && alike >= 0.4)) {
        matched += Math.min(x.length, y.length);
        return true;
      }
      const vague = !x || !y || (a.emoji && b.emoji) || (n > 1 && (i === 0 || i === n - 1));
      return vague && inPlace(a, b);
    });
    if (fits && matched >= ENOUGH) return n;
  }
  return 0;
}

/**
 * 把下一张（第 at 张）截图里的消息接在后面，和前一张重复的只留一份（repeated：重复了几条）。
 * tail：前一张最后写着的时间，下面还没有消息的，标给这一张的第一条。day：截图是哪天的（见 stampOf）。
 */
export function addShot(rows: readonly ShotRow[], shot: Shot, at: number, tail: string | null, day: string): { rows: ShotRow[]; repeated: number } {
  const repeated = overlapOf(
    rows.map((r) => r.read),
    shot.messages,
  );
  const from = rows.length - repeated;
  const id = Math.max(0, ...rows.map((r) => r.id)) + 1;
  const timed = (label: string | null): Pick<ShotRow, 'label' | 'time'> => ({ label, time: label && stampOf(label, day) });
  const joined = rows.map((row, i): ShotRow => {
    const again = shot.messages[i - from];
    if (!again) return row;
    // 用截全了的那一份。看不出来的：只重复了这一条，用长的；不止一条，前一张的最后一条下半截可能没截到，用后一张的，别的用前一张的
    const { read } = row;
    const fuller = read.cut !== again.cut ? read.cut : repeated === 1 ? again.text.length > read.text.length : i === rows.length - 1;
    // 用户改过的字不动；时间在后一张里才看得到的，补上
    const text = fuller && row.text === read.text ? again.text : row.text;
    return { ...row, text, ...(fuller && { read: again, shot: at }), ...(!read.label && !row.time && again.label ? timed(again.label) : null) };
  });
  const added = shot.messages.slice(repeated).map((read, i): ShotRow => {
    const { side, text } = read;
    return { id: id + i, shot: at, read, side, text, ...timed(read.label ?? (i === 0 && repeated === 0 ? tail : null)), removed: false };
  });
  return { rows: [...joined, ...added], repeated };
}

/** 核对好了，要放进正文的：去掉了的、没有字的不放。写在它们上面的时间，说的也是下面的几条，让给下一条。 */
export function linesOf(rows: readonly ShotRow[]): Required<ChatLine>[] {
  const lines: Required<ChatLine>[] = [];
  let above: string | null = null;
  for (const { side, text, time, removed } of rows) {
    above = time ?? above;
    if (removed || !text.trim()) continue;
    lines.push({ side, text: text.trim(), time: above });
    above = null;
  }
  return lines;
}
