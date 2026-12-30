/**
 * 从聊天截图里取出聊天记录：分出一条条消息、是谁说的、什么时候说的，几张截图接起来，很长的截图从哪里切开（chatShot.ts）；
 * 核对好了插入正文（actions.ts）。截图在这里是画出来的几块颜色，字和字的位置也是编的。
 * 真的截图、系统认字、核对的对话框见 tests/e2e/chat-shot.e2e.ts。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { addShot, chatColumn, cutRows, linesOf, readBubbles, stampOf, type Pixels, type Shot, type ShotMessage, type ShotRow } from '../../src/renderer/src/chatShot';
import { MAX_IMAGE_BYTES } from '../../src/shared/assets';
import type { DocJson, TextLine } from '../../src/shared/types';
import { bootRenderer, typeText, type Rig } from './harness';

// ---------------------------------------------------------------------------
// 画一张截图
// ---------------------------------------------------------------------------

type Color = [number, number, number];
const PAGE: Color = [237, 237, 237];
const THEM: Color = [255, 255, 255];
const ME: Color = [149, 236, 105];
const QUOTE: Color = [225, 225, 225];
const FACE: Color = [90, 90, 140];
const YELLOW: Color = [255, 204, 77];
const WIDTH = 390;

class Paper {
  readonly lines: TextLine[] = [];
  readonly px: Pixels;
  constructor(readonly height: number, page: (x: number, y: number) => Color = () => PAGE) {
    this.px = { width: WIDTH, height, data: new Uint8ClampedArray(WIDTH * height * 4) };
    this.fill(0, 0, WIDTH, height, page);
  }
  fill(x0: number, y0: number, w: number, h: number, color: Color | ((x: number, y: number) => Color)): void {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.px.data.set([...(typeof color === 'function' ? color(x, y) : color), 255], (y * WIDTH + x) * 4);
  }
  read(): Shot {
    return readBubbles(this.px, this.lines);
  }
  /** 一行字：隔几个像素一道黑的笔画。返回它有多宽。 */
  text(x: number, y: number, text: string, size = 17): number {
    const w = widthOf(text, size);
    for (let i = x; i < x + w; i += 4) this.fill(i, y, 1, size, [30, 30, 30]);
    this.lines.push({ text, x: x / WIDTH, y: y / this.height, w: w / WIDTH, h: size / this.height });
    return w;
  }
  centered(y: number, text: string, size = 12): void {
    this.text(Math.round((WIDTH - widthOf(text, size)) / 2), y, text, size);
  }
  /** 一个圆角的方块：头尾各有四行窄一点。 */
  box(x: number, y: number, w: number, h: number, color: Color | ((x: number, y: number) => Color)): void {
    this.fill(x, y + 4, w, h - 8, color);
    for (const [i, inset] of [3, 2, 1, 1].entries()) for (const row of [y + i, y + h - 1 - i]) this.fill(x + inset, row, w - 2 * inset, 1, color);
  }
  /** 一个气泡，字一行行写在里面；right：靠右。返回它的底边。 */
  bubble(y: number, rows: string[], right: boolean, color: Color | ((x: number, y: number) => Color), width = Math.max(...rows.map((r) => widthOf(r, 17))) + 24): number {
    const h = Math.max(1, rows.length) * 24 + 16;
    const x = right ? WIDTH - 60 - width : 60;
    this.fill(right ? WIDTH - 52 : 12, y, 40, 40, FACE);
    this.box(x, y, width, h, color);
    this.fill(right ? x + width : x - 5, y + 15, 5, 10, color); // 朝着说话人的小尖角
    rows.forEach((row, i) => row && this.text(x + 12, y + 11 + i * 24, row));
    return y + h;
  }
}

/** 汉字和全角标点一个字宽，别的半个。 */
function widthOf(text: string, size: number): number {
  return Math.round([...text].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? size : size / 2), 0));
}

/** 一张微信样子的截图。“<”对方说的，“>”我说的（换行写成 ⏎，空着的是只有一个表情），“@”时间，“#”撤回之类的提示，“=”引用（跟在我说的后面）。 */
function shot(name: string, items: string[], page?: (x: number, y: number) => Color): Shot {
  const paper = new Paper(100 + items.length * 110, page);
  paper.text(28, 14, '9:41', 15);
  if (name) paper.centered(58, name, 17);
  let y = 100;
  for (const item of items) {
    const text = item.slice(1);
    if (item[0] === '@' || item[0] === '#') {
      paper.centered(y, text);
      y += 26;
    } else if (item[0] === '=') y = paper.bubble(y - 8, [text], true, QUOTE) + 12;
    else y = paper.bubble(y, text.split('⏎'), item[0] === '>', item[0] === '>' ? ME : THEM) + 12;
  }
  return paper.read();
}

/** 认出来的大样：“<”对方说的，“>”我说的，前面是标着的时间；存疑的后面有个“?!”，没截全的有个“…”，有表情的有个“☺”。 */
const outline = (list: readonly ShotMessage[]): string[] =>
  list.map((m) => `${m.label ? `@${m.label} ` : ''}${m.side === 'me' ? '>' : '<'}${m.text.replaceAll('\n', '⏎')}${m.doubtful ? '?!' : ''}${m.cut ? '…' : ''}${m.emoji ? '☺' : ''}`);

// ---------------------------------------------------------------------------

describe('一张截图', () => {
  it('名字、一条条消息、是谁说的、标着的时间；手机上的钟、撤回的提示不算', () => {
    const got = shot('林晓', ['@昨天 21:14', '<到家了吗', '>刚到', '>洗澡去了', '#你撤回了一条消息', '@08:05', '<早']);
    expect(got.name).toBe('林晓');
    expect(outline(got.messages)).toEqual(['@昨天 21:14 <到家了吗', '>刚到', '>洗澡去了', '@08:05 <早']);
    expect(got.tail).toBeNull();
    // 每一条在截图上的位置：对方的靠左，我的靠右，从上到下
    const [first, second] = got.messages.map((m) => m.box);
    expect(first!.x).toBeCloseTo(55 / WIDTH, 2);
    expect(second!.x + second!.w).toBeCloseTo((WIDTH - 55) / WIDTH, 2);
    expect(second!.y).toBeGreaterThan(first!.y + first!.h);
  });

  it('没有截到最上面那一截：不把时间当成名字；写在正中间的手机时钟，不当成标给第一条的时间；最下面的时间留给下一张', () => {
    const cropped = new Paper(260);
    cropped.centered(20, '昨天 21:14', 15);
    cropped.bubble(60, ['到家了吗'], false, THEM);
    cropped.bubble(120, ['刚到'], true, ME);
    cropped.centered(200, '08:05', 15);
    expect(cropped.read()).toMatchObject({ name: '', tail: '08:05' });
    expect(outline(cropped.read().messages)).toEqual(['@昨天 21:14 <到家了吗', '>刚到']);

    const old = new Paper(260);
    old.centered(8, '21:14', 13);
    old.centered(50, '林晓', 17);
    old.bubble(90, ['到家了吗'], false, THEM);
    old.bubble(150, ['刚到'], true, ME);
    expect(old.read()).toMatchObject({ name: '林晓', tail: null });
    expect(outline(old.read().messages)).toEqual(['<到家了吗', '>刚到']);
  });

  it('被标题栏、输入框切掉一截的，标上没截全；名字照样认得出来，字号调得很大也一样', () => {
    const paper = new Paper(420);
    paper.bubble(70, ['看不见的一行', '后面半句话'], false, THEM);
    paper.lines.shift();
    paper.bubble(150, ['到家了吗'], true, ME);
    paper.bubble(330, ['好那我提前半小时出门在出', '看不见的一行'], false, THEM, 258);
    paper.lines.pop();
    paper.fill(0, 0, WIDTH, 98, PAGE);
    paper.fill(0, 362, WIDTH, 58, [247, 247, 247]);
    paper.centered(58, '林晓', 12);
    const got = paper.read();
    expect(got.name).toBe('林晓');
    expect(outline(got.messages)).toEqual(['<后面半句话…', '>到家了吗', '<好那我提前半小时出门在出…']);

    // 圆角小得看不出来的（电脑上的窗口）：说不准截全了没有，不标
    const square = new Paper(200);
    square.fill(60, 40, 100, 40, THEM);
    square.text(72, 51, '到家了吗');
    square.fill(260, 100, 70, 40, ME);
    square.text(272, 111, '刚到');
    expect(outline(square.read().messages)).toEqual(['<到家了吗', '>刚到']);
  });

  it('居中写在一小块底色上的（有背景图时的时间、“以下是新消息”）：是时间就标给下面那一条，不是的不要', () => {
    const paper = new Paper(360);
    const pill = (y: number, text: string): void => {
      const w = widthOf(text, 12) + 16;
      paper.fill(Math.round((WIDTH - w) / 2), y, w, 24, [205, 205, 205]);
      paper.centered(y + 6, text);
    };
    pill(20, '昨天 21:14');
    paper.bubble(60, ['到家了吗'], false, THEM);
    pill(120, '以下是新消息');
    paper.bubble(160, ['刚到'], true, ME);
    paper.bubble(220, ['好'], false, THEM);
    expect(outline(paper.read().messages)).toEqual(['@昨天 21:14 <到家了吗', '>刚到', '<好']);
  });

  it('写不下才换的行接起来，用户自己换的行还是换行；标点跟着前面的字一起挪下去的，也是写不下', () => {
    const got = shot('林晓', [
      '<好那我提前半小时出门在出口⏎等你要是堵车我给你发消息',
      '>早⏎今天降温',
      '<标题是年度总结和计划（终⏎稿）》，你看下',
      '<Let me know when you get⏎there',
      '>What about the famous steam-⏎pot chicken over there',
    ]);
    expect(outline(got.messages)).toEqual([
      '<好那我提前半小时出门在出口等你要是堵车我给你发消息',
      '>早⏎今天降温',
      '<标题是年度总结和计划（终稿）》，你看下',
      '<Let me know when you get there',
      '>What about the famous steam-pot chicken over there',
    ]);
    // 都是很短的几句，没有更宽的可以比：气泡还不到半个屏幕宽，换行就是自己换的
    expect(outline(shot('林晓', ['<到家了⏎早点睡', '>好⏎你也是']).messages)).toEqual(['<到家了⏎早点睡', '>好⏎你也是']);
  });

  it('只有表情的气泡留一条空的；引用、语音、右边的白色卡片都留着，标上存疑，说话的人没弄错', () => {
    const paper = new Paper(700);
    let y = paper.bubble(40, ['到家了吗'], false, THEM) + 12;
    y = paper.bubble(y, [''], false, THEM, 41) + 12;
    y = paper.bubble(y, ['刚到'], true, ME) + 4;
    y = paper.bubble(y, ['林晓：到家了吗'], true, QUOTE) + 12;
    y = paper.bubble(y, ['5″'], false, THEM) + 12;
    y = paper.bubble(y, ['转账给林晓', '微信转账'], true, THEM, 240) + 12;
    paper.bubble(y, ['好'], true, ME);
    expect(outline(paper.read().messages)).toEqual(['<到家了吗', '<', '>刚到', '>林晓：到家了吗?!', '<5″?!', '>转账给林晓⏎微信转账?!', '>好']);
  });

  it('链接卡片和对方的消息一个底色，不过字有大有小：也存疑', () => {
    const paper = new Paper(400);
    let y = paper.bubble(40, ['你看这个'], false, THEM) + 12;
    paper.box(60, y, 240, 80, THEM);
    paper.text(72, y + 12, '周末去哪儿玩');
    paper.text(72, y + 52, '公众号', 12);
    y += 92;
    paper.bubble(y, ['好', '去第三个'], true, ME);
    expect(outline(paper.read().messages)).toEqual(['<你看这个', '<周末去哪儿玩⏎公众号?!', '>好⏎去第三个']);
  });

  it('有表情的标出来：混在字里的、只有表情的；黑字、蓝色的链接、引用旁边的彩条不算', () => {
    const paper = new Paper(700);
    let y = paper.bubble(40, ['到家了吗'], false, THEM) + 12;
    paper.bubble(y, ['蹭了一遍兮'], true, ME);
    paper.fill(WIDTH - 60 - 12 - 17, y + 11, 17, 17, YELLOW);
    y += 52;
    paper.bubble(y, [''], false, THEM, 41);
    paper.fill(72, y + 11, 17, 17, YELLOW);
    y += 52;
    paper.bubble(y, ['看这个链接'], false, THEM);
    paper.fill(72, y + 11, 60, 17, [40, 110, 230]);
    y += 52;
    // 回复：气泡里套着引用，引用左边一道彩色的线
    paper.box(60, y, 200, 90, THEM);
    paper.box(70, y + 8, 180, 34, [247, 247, 247]);
    paper.fill(68, y + 8, 5, 34, [40, 170, 130]);
    paper.text(82, y + 17, '到家了吗', 13);
    paper.text(72, y + 60, '问你呢');
    paper.bubble(y + 102, ['到了'], true, ME);
    expect(outline(paper.read().messages)).toEqual(['<到家了吗', '>蹭了一遍兮☺', '<☺', '<看这个链接', '<问你呢', '<到家了吗?!', '>到了']);
  });

  it('时间写在每个气泡角上的（WhatsApp）、写在气泡旁边的（LINE）：都不要', () => {
    const got = shot('Alex', ['<Are you coming? 21:14', '>Yes! On my way 21:15 ✓✓', '<See you at 7:30⏎21:16']);
    expect(outline(got.messages)).toEqual(['<Are you coming?', '>Yes! On my way', '<See you at 7:30']);
    // 只有一条的末尾是几点几分：那是他说的话
    expect(outline(shot('林晓', ['<几点到', '>大概 21:15', '<好']).messages)).toEqual(['<几点到', '>大概 21:15', '<好']);

    const line = new Paper(300);
    line.bubble(40, ['到家了吗'], false, THEM, 110);
    line.text(176, 64, '21:14', 10);
    line.bubble(110, ['刚到'], true, ME, 120);
    line.text(180, 134, '21:15', 10);
    line.bubble(180, ['早点睡'], false, THEM);
    expect(outline(line.read().messages)).toEqual(['<到家了吗', '>刚到', '<早点睡']);
  });

  it('聊天背景是一张花纹的图：照样分得出气泡和时间', () => {
    const stripes = (x: number, y: number): Color => (y < 88 ? PAGE : (x + y) % 90 < 45 ? [230, 130, 60] : [143, 163, 181]);
    const got = shot('林晓', ['@昨天 21:14', '<到家了吗', '>刚到'], stripes);
    expect(got.name).toBe('林晓');
    expect(outline(got.messages)).toEqual(['@昨天 21:14 <到家了吗', '>刚到']);
  });

  it('底色慢慢变过去的（iMessage 的蓝色气泡、渐变的背景）：还是一条一条的，不存疑', () => {
    const paper = new Paper(500, (_, y) => [120 + y / 5, 200 - y / 10, 160]);
    const blue = (_: number, y: number): Color => [90 - y / 8, 160 - y / 10, 255];
    let y = paper.bubble(40, ['到家了吗'], false, THEM) + 12;
    y = paper.bubble(y, ['刚到，路上堵了', '你先睡'], true, blue) + 12;
    y = paper.bubble(y, ['好'], false, THEM) + 12;
    paper.bubble(y + 150, ['晚安'], true, blue);
    expect(outline(paper.read().messages)).toEqual(['<到家了吗', '>刚到，路上堵了⏎你先睡', '<好', '>晚安']);
  });

  it('键盘开着、输入框里写了一半：按键和没发出去的字都不是消息；背景是花纹的也一样', () => {
    const KEYS: Color = [209, 211, 217];
    for (const page of [undefined, (x: number, y: number): Color => ((x + y) % 90 < 45 ? [185, 201, 168] : [143, 163, 181])]) {
      const paper = new Paper(700, page);
      paper.bubble(40, ['到家了吗'], false, THEM);
      paper.bubble(100, ['刚到'], true, ME);
      paper.fill(0, 300, WIDTH, 56, [247, 247, 247]);
      paper.fill(50, 308, 250, 40, THEM);
      paper.text(60, 320, '那明天见');
      paper.fill(0, 356, WIDTH, 344, KEYS);
      ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].forEach((row, i) =>
        [...row].forEach((key, j) => {
          const x = Math.round((WIDTH - row.length * 38) / 2) + j * 38;
          paper.fill(x + 3, 366 + i * 54, 32, 42, THEM);
          paper.text(x + 14, 378 + i * 54, key);
        }),
      );
      expect(outline(paper.read().messages), page ? '花纹' : '一种颜色').toEqual(['<到家了吗', '>刚到']);
    }
  });

  it('输入框和页面一个颜色、只画了一圈边（iMessage）：里面的提示、旁边的按钮不是消息', () => {
    const paper = new Paper(320, () => THEM);
    const GRAY: Color = [233, 233, 235];
    paper.bubble(40, ['到家了吗'], false, GRAY);
    paper.bubble(100, ['刚到'], true, [10, 124, 255]);
    paper.fill(12, 262, 34, 34, GRAY);
    paper.fill(56, 262, 320, 34, [190, 190, 195]);
    paper.fill(58, 264, 316, 30, THEM);
    paper.text(70, 271, 'iMessage', 15);
    expect(outline(paper.read().messages)).toEqual(['<到家了吗', '>刚到']);
  });

  it('截了整个窗口：只看聊天那一栏，左边一列名单、窗口外面的阴影不要；两栏的颜色只差一点点也分得开', () => {
    for (const margin of [0, 24]) {
      const right = WIDTH - margin;
      const outside = (x: number, y: number): boolean => x < margin || x >= right || y < margin || y >= 420 - margin;
      const paper = new Paper(420, (x, y) => (outside(x, y) ? [255, 0, 255] : x < 130 ? [241, 241, 241] : PAGE));
      paper.fill(margin, 60, 130 - margin, 40, [222, 222, 222]); // 选中的那个聊天
      for (let i = 0; i < 6; i++) paper.fill(margin + 6, 64 + i * 44, 32, 32, FACE);
      expect(chatColumn(paper.px), `四周空出 ${margin}`).toEqual([130, right]);
    }
  });

  it('手机上的截图：整个宽度都是聊天，一个挨一个的头像、花纹的背景都不算分界', () => {
    const paper = new Paper(900);
    for (let y = 60; y < 860; y += 52) paper.bubble(y, ['嗯'], false, THEM);
    expect(chatColumn(paper.px)).toEqual([0, WIDTH]);
    expect(chatColumn(new Paper(900, (x, y) => ((x + y) % 90 < 45 ? [185, 201, 168] : [143, 163, 181])).px)).toEqual([0, WIDTH]);
  });

  it('头像和旁边的字连成一行认出来的：字还是那个气泡里的', () => {
    const paper = new Paper(300);
    paper.bubble(60, ['早', '今天降温'], false, THEM);
    paper.bubble(140, ['收到'], true, ME);
    const [first] = paper.lines;
    // 大半在气泡里、大半在头像上，都一样
    for (const x of [14, 2]) {
      Object.assign(first!, { text: '口早', x: x / WIDTH, w: ((x === 2 ? 76 : 89) - x) / WIDTH });
      expect(outline(paper.read().messages), `从 ${x} 开始`).toEqual(['<口早⏎今天降温', '>收到']);
    }
  });

  it('头像里的字不是消息，也不是名字；没有气泡的图片：一条都没有', () => {
    const paper = new Paper(300);
    paper.bubble(60, ['到家了吗'], false, THEM);
    paper.text(20, 70, '林', 22);
    const got = paper.read();
    expect(got.name).toBe('');
    expect(outline(got.messages)).toEqual(['<到家了吗']);
    const letter = new Paper(300);
    letter.text(40, 40, '今天天气很好');
    expect(letter.read()).toEqual({ name: '', messages: [], tail: null });
    expect(new Paper(50).read()).toEqual({ name: '', messages: [], tail: null });
  });

  it('很长的截图切成几段来认，每一刀都不切到字；不长的不切', () => {
    expect(cutRows(new Paper(1000).px)).toEqual([0, 1000]);
    const paper = new Paper(6000);
    for (let y = 20; y < 5900; y += 76) paper.bubble(y, ['一句话', '又一行'], y % 2 === 0, ME);
    const cuts = cutRows(paper.px);
    expect(cuts[0]).toBe(0);
    expect(cuts.at(-1)).toBe(6000);
    expect(cuts.length).toBeGreaterThan(5);
    cuts.slice(1).forEach((cut, i) => {
      expect(cut - cuts[i]!).toBeLessThan(WIDTH * 3);
      for (const { y, h } of paper.lines) expect(cut <= y * 6000 || cut >= (y + h) * 6000).toBe(true);
    });
  });
});

describe('截图上写的时间是哪一刻', () => {
  // 2026-12-29 是星期二
  it.each([
    ['21:14', '2026-12-29T21:14:00'],
    ['昨天 08:05', '2026-12-28T08:05:00'],
    ['前天下午3:20', '2026-12-27T15:20:00'],
    ['星期三 下午3:20', '2026-12-23T15:20:00'],
    ['周二 9:00', '2026-12-22T09:00:00'],
    ['星期日 21:14', '2026-12-27T21:14:00'],
    ['12月27日 晚上21:14', '2026-12-27T21:14:00'],
    ['12月30日 9:14', '2025-12-30T09:14:00'],
    ['12月5日18:30', '2026-12-05T18:30:00'],
    ['2024年2月29日 上午12:05', '2024-02-29T00:05:00'],
    ['2026/12/5 18:30', '2026-12-05T18:30:00'],
    ['中午1：20', '2026-12-29T13:20:00'],
    ['Yesterday 6:42 PM', '2026-12-28T18:42:00'],
    ['Wed 12:10 a.m.', '2026-12-23T00:10:00'],
    ['2月29日 10:00', '2024-02-29T10:00:00'],
    ['Wednesday 12:10 AM', '2026-12-23T00:10:00'],
    ['Fri, Dec 25 at 6:42 PM', '2026-12-25T18:42:00'],
    ['Dec 5, 2025, 09:12', '2025-12-05T09:12:00'],
    ['大概 21:15', null],
    ['2月30日 10:00', null],
    ['25:10', null],
    ['12月27日', null],
    ['', null],
  ])('%s', (label, stamp) => {
    expect(stampOf(label, '2026-12-29')).toBe(stamp);
  });
});

describe('几张截图接起来', () => {
  const DAY = '2026-12-29';
  /**
   * 把几张截图（每张是几条消息，最后可以跟着一个“@时间”）依次接起来。气泡有多宽照字数算；
   * “认出来的字~原来的字”：没认对的，气泡照原来的字；“…”：没截全。
   */
  const chain = (...shots: string[][]): ReturnType<typeof edited> => edited((rows) => rows, ...shots);
  /** between：接上第一张以后，用户改了什么。 */
  function edited(between: (rows: ShotRow[]) => ShotRow[], ...shots: string[][]): { rows: string[]; repeated: number; all: ShotRow[] } {
    let rows: ShotRow[] = [];
    let tail: string | null = null;
    let repeated = 0;
    shots.forEach((items, at) => {
      const messages: Shot['messages'] = [];
      let label: string | null = null;
      for (const item of items) {
        if (item[0] === '@') label = item.slice(1);
        else {
          const side = item[0] === '>' ? 'me' : 'them';
          const [text, full] = item.slice(1).replace('…', '').split('~') as [string, string?];
          const w = Math.min(0.66, 0.06 + (full ?? text).length * 0.044);
          messages.push({ side, text, label, doubtful: false, cut: item.includes('…'), emoji: text.includes('☺'), box: { x: side === 'me' ? 0.85 - w : 0.15, y: 0, w, h: 0.05 } });
          label = null;
        }
      }
      ({ rows, repeated } = addShot(rows, { name: '', messages, tail: label }, at, tail, DAY));
      tail = label;
      if (at === 0) rows = between(rows);
    });
    const shown = rows.filter((r) => !r.removed);
    return { rows: shown.map((r) => `${r.label ? `@${r.label} ` : ''}${r.side === 'me' ? '>' : '<'}${r.text}`), repeated, all: rows };
  }

  it('重复的几条只留一份，差一两个字的也算；接着编号，记得各在哪张截图上', () => {
    const { rows, repeated, all } = chain(['<你明天几点到', '>三点二十到虹桥', '<那我提前出门'], ['>三点二十到虹挢', '<那我提前出门', '>好']);
    expect(rows).toEqual(['<你明天几点到', '>三点二十到虹桥', '<那我提前出门', '>好']);
    expect(repeated).toBe(2);
    expect(all.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(all.map((r) => r.shot)).toEqual([0, 0, 1, 1]);
  });

  it('挨着截图上下边、只截到一半的那条，用截全了的那一份', () => {
    expect(
      chain(['<第一句话', '>我刚才说的那件事', '<好那我提前半小时…~好那我提前半小时出门，在出口等你'], ['>说的那件事…~我刚才说的那件事', '<好那我提前半小时出门，在出口等你', '>行']).rows,
    ).toEqual(['<第一句话', '>我刚才说的那件事', '<好那我提前半小时出门，在出口等你', '>行']);
    // 只重复了这一条；看不出哪一份没截全的，用长的
    expect(chain(['<好那我提前半小时~好那我提前半小时出门'], ['<好那我提前半小时出门', '>行']).rows).toEqual(['<好那我提前半小时出门', '>行']);
    // 只露出头几行、最后几行的
    expect(chain(['<第一句话', '<好那我提前…~好那我提前半小时出门，在出口等你'], ['<好那我提前半小时出门，在出口等你', '>行']).rows).toEqual(['<第一句话', '<好那我提前半小时出门，在出口等你', '>行']);
    expect(chain(['<第一句话', '<好那我提前半小时出门，在出口等你'], ['<在出口等你…~好那我提前半小时出门，在出口等你', '>行']).rows).toEqual(['<第一句话', '<好那我提前半小时出门，在出口等你', '>行']);
    // 字只露出一半的，认出来是乱的，气泡还是一样宽
    expect(chain(['<第一句话', '>三点二十到虹桥', '<暴天酵迴…~周六一起吃饭吗'], ['>三点二十到虹桥', '<周六一起吃饭吗', '>行']).rows).toEqual(['<第一句话', '>三点二十到虹桥', '<周六一起吃饭吗', '>行']);
    expect(chain(['<第一句话', '<周文一起吃反口…~周六一起吃饭吗'], ['<周六一起吃饭吗', '>行']).rows).toEqual(['<第一句话', '<周六一起吃饭吗', '>行']);
  });

  it('夹在中间的一条，两次认得不一样（很短的、有表情的、没认出字的）：气泡对得上就行', () => {
    const { rows, repeated } = chain(['<你看这个', '>5"~5″', '<☺兮~☺', '>~？', '<早点睡吧'], ['>5~5″', '<☺念~☺', '>？', '<早点睡吧', '>好']);
    expect(rows).toEqual(['<你看这个', '>5"', '<☺兮', '>', '<早点睡吧', '>好']);
    expect(repeated).toBe(4);
  });

  it('只重复了很短的一条（“收到”），也去掉；一个字的（“嗯”）可能真的说了两遍，两条都留着', () => {
    expect(chain(['<早', '>收到'], ['>收到', '<好'])).toMatchObject({ rows: ['<早', '>收到', '<好'], repeated: 1 });
    expect(chain(['<在吗', '>嗯'], ['>嗯', '<吃饭了吗'])).toMatchObject({ rows: ['<在吗', '>嗯', '>嗯', '<吃饭了吗'], repeated: 0 });
  });

  it('没有重复的照样接上：最后一句碰巧一样、前面不一样的，说的人不一样的，都不是重复', () => {
    expect(chain(['<明天见', '>好的'], ['<别忘了带伞', '>好的']).rows).toEqual(['<明天见', '>好的', '<别忘了带伞', '>好的']);
    expect(chain(['<我已经到家了'], ['>我已经到家了'])).toMatchObject({ rows: ['<我已经到家了', '>我已经到家了'], repeated: 0 });
  });

  it('用户在前一张里改过的、去掉的、换了人说的，接上后一张以后还是他改的样子，也照样对得上', () => {
    const { rows, repeated } = edited(
      (list) => list.map((r) => (r.id === 1 ? { ...r, removed: true } : r.id === 2 ? { ...r, side: 'them' as const } : r.id === 3 ? { ...r, text: '那我提前出门😂', label: null, time: null } : r)),
      ['<林晓：明天几点到', '>三点二十到虹桥', '@08:05', '<那我提前出门兮'],
      ['<林晓：明天几点到', '>三点二十到虹桥', '@08:05', '<那我提前出门兮', '>好'],
    );
    expect(repeated).toBe(3);
    expect(rows).toEqual(['<三点二十到虹桥', '<那我提前出门😂', '>好']);
  });

  it('前一张最下面写着的时间，标给后一张的第一条；重复的那条在后一张里才看得到时间，也补上', () => {
    const { rows, all } = chain(['<在吗', '@昨天 08:05'], ['>刚看到']);
    expect(rows).toEqual(['<在吗', '@昨天 08:05 >刚看到']);
    expect(all[1]!.time).toBe('2026-12-28T08:05:00');
    expect(chain(['<我已经到家了'], ['@昨天 08:05', '<我已经到家了', '>好']).all[0]!.time).toBe('2026-12-28T08:05:00');
  });
});

// ---------------------------------------------------------------------------
// 放进正文
// ---------------------------------------------------------------------------

describe('核对好了', () => {
  let rig: Rig | undefined;
  afterEach(async () => {
    await rig?.dispose();
    rig = undefined;
  });

  const inline = (node: DocJson): string => (node.content ?? []).map((c) => (c.type === 'hardBreak' ? '⏎' : (c.text ?? ''))).join('');
  const screen = (r: Rig): string[] =>
    (r.controller.editor.getJSON() as DocJson).content!.map((n) =>
      n.type === 'figure'
        ? n.content![0]!.content!.map((m) => `${m.attrs?.time ? `${m.attrs.time as string} ` : ''}${m.type === 'chatName' ? '' : m.attrs!.side === 'me' ? '>' : '<'}${inline(m)}`).join(' | ')
        : `p:${inline(n)}`,
    );

  async function entry(): Promise<Rig> {
    const r = (rig = await bootRenderer());
    await r.actions.newArticle();
    typeText(r.controller, '上面');
    return r;
  }
  const dialog = (r: Rig): string | undefined => r.store.getState().dialog?.kind;

  /** 核对的一条：“<”对方说的，“>”我说的。 */
  const row = (item: string, time: string | null = null, removed = false): ShotRow => {
    const read: ShotMessage = { side: item[0] === '>' ? 'me' : 'them', text: item.slice(1), label: null, doubtful: false, cut: false, emoji: false, box: { x: 0, y: 0, w: 1, h: 1 } };
    return { id: 1, shot: 0, read, side: read.side, text: read.text, label: null, time, removed };
  };

  it('去掉了的、空着的不放；写在它们上面的时间，让给下面留着的那一条', () => {
    const [night, morning] = ['2026-12-28T21:14:00', '2026-12-29T08:05:00'];
    const lines = linesOf([row('<5″', night, true), row('>', null), row('<到家了吗'), row('>刚到'), row('<多余的', morning, true), row('>早', morning), row('<走了', night, true)]);
    expect(lines).toEqual([
      { side: 'them', text: '到家了吗', time: night },
      { side: 'me', text: '刚到', time: null },
      { side: 'me', text: '早', time: morning },
    ]);
  });

  it('放在光标处，光标到最后一条的末尾；一步撤销', async () => {
    const r = await entry();
    r.actions.askChatShot();
    expect(dialog(r)).toBe('chat-shot');
    r.actions.submitChatShot(' 林晓 ', [row('<早\n降温了 ', '2026-12-28T08:05:00'), row('>'), row('>收到')]);
    expect(dialog(r)).toBeUndefined();
    expect(screen(r)).toEqual(['p:上面', '林晓 | 2026-12-28T08:05:00 <早⏎降温了 | >收到', 'p:']);
    typeText(r.controller, '啦');
    expect(screen(r)[1]).toBe('林晓 | 2026-12-28T08:05:00 <早⏎降温了 | >收到啦');
    await r.main.settle();
    expect(r.main.text(r.current())).toBe('上面\n林晓\n早\n降温了\n收到啦\n\n');
    r.controller.undo();
    r.controller.undo();
    expect(screen(r)).toEqual(['p:上面']);
  });

  it('换了一篇文章，对话框跟着关掉；只读的文章、别的系统上打不开', async () => {
    const r = await entry();
    const first = r.current();
    await r.actions.newArticle();
    typeText(r.controller, '另一篇');
    r.actions.askChatShot();
    await r.actions.selectArticle(first);
    expect(dialog(r)).toBeUndefined();

    r.store.setState({ platform: 'win32' });
    await r.actions.runCommand('chatFromShot');
    expect(dialog(r)).toBeUndefined();
    r.store.setState({ platform: 'darwin' });
    await r.actions.runCommand('chatFromShot');
    expect(dialog(r)).toBe('chat-shot');
    r.store.closeDialog();

    await r.actions.trashArticle(first);
    await r.actions.setNav({ kind: 'trash' });
    await r.actions.selectArticle(first);
    r.actions.askChatShot();
    expect(dialog(r)).toBeUndefined();
  });

  it('不要了：还没认出东西的直接关；认出来了的先问一声，点“继续核对”就留着', async () => {
    const r = await entry();
    r.actions.askChatShot();
    await r.actions.leaveChatShot(false);
    expect(dialog(r)).toBeUndefined();
    expect(r.main.confirms).toHaveLength(0);

    r.actions.askChatShot();
    r.main.confirmAnswers.push(1);
    await r.actions.leaveChatShot(true);
    expect(dialog(r)).toBe('chat-shot');
    r.main.confirmAnswers.push(0);
    await r.actions.leaveChatShot(true);
    expect(dialog(r)).toBeUndefined();
    expect(screen(r)).toEqual(['p:上面']);
  });

  it('粘贴进正文的图片太大：说的是太大了，不是“意料之外的错误”', async () => {
    const r = await entry();
    const file = new File([], '长图.png', { type: 'image/png' });
    Object.defineProperty(file, 'size', { value: MAX_IMAGE_BYTES + 1 });
    r.actions.insertImageFiles([file]);
    await r.main.settle();
    expect(r.store.getState().toasts.map((x) => x.message)).toEqual(['“长图.png”没有放进来：这张图片太大了：单张不能超过 50 MB']);
  });
});
