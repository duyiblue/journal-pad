/**
 * 字的颜色和底色，在真实的应用里：工具栏上的 A 和点开的两排颜色、格式刷、输入法、存好重新打开、剪贴板、历史版本的预览、英文界面，
 * 以及画出来的样子——深浅两种界面里都看得清，连着几行的底色中间没有缝，也不盖住上一行的字。
 * 规则本身（和别的格式、撤销、只读怎么配合，别处来的颜色认成哪一种）见 tests/renderer/color.test.ts。
 */

import { expect, test } from '@playwright/test';
import { COLOR_NAMES, COLORS, type ColorMark, type ColorName } from '../../src/renderer/src/editor/color';
import { BUNDLED_FONTS } from '../../src/renderer/src/editor/fonts';
import { clickOn, createFile, doc, DOC_END, dragOver, launch, MOD, openFile, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const button = () => r.page.getByTestId('tb-color');

/** 从工具栏上选一种颜色；null 是那一排的头一格（默认）。 */
async function pick(mark: ColorMark, name: ColorName | null): Promise<void> {
  await button().click();
  await r.page.getByTestId(`${mark}-${name ?? 'default'}`).click();
  await expect(r.page.getByTestId('color-menu')).toHaveCount(0);
  await expect(doc(r)).toBeFocused();
}

/** 色值 → 名字，好把页面上的颜色写成好读的样子。 */
const NAMES = Object.fromEntries(COLOR_NAMES.flatMap((name) => [COLORS[name].textColor, COLORS[name].highlight].map((hex) => [hex, name])));

/** 正文（或者 where 里）的每一截字：红字是 字(red)，黄底是 [字]yellow，和界面测试里写的一样。 */
const look = (where = '.page-body .jp-doc'): Promise<string> =>
  r.page.locator(where).evaluate((el, names) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let out = '';
    while (walker.nextNode()) {
      const at = walker.currentNode.parentElement!;
      const color = (cls: string): string | undefined => names[(at.closest(cls) as HTMLElement | null)?.style.getPropertyValue('--c').trim() ?? ''];
      const ink = color('.jp-color');
      const paper = color('.jp-highlight');
      const text = walker.currentNode.textContent + (ink ? `(${ink})` : '');
      out += paper ? `[${text}]${paper}` : text;
    }
    return out;
  }, NAMES);

/** 把第一段截下来看像素。scale：页面上的一个像素是几个；at(x, y)：那一点的红、绿、蓝。 */
async function pixels(): Promise<{ width: number; height: number; scale: number; at: (x: number, y: number) => [number, number, number] }> {
  const p = doc(r).locator('p').first();
  const png = (await p.screenshot()).toString('base64');
  const { width, height, bitmap } = await r.app.evaluate(({ nativeImage }, data) => {
    const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
    return { ...image.getSize(), bitmap: image.toBitmap().toString('base64') };
  }, png);
  const bgra = Buffer.from(bitmap, 'base64');
  const at = (x: number, y: number): [number, number, number] => {
    const i = (y * width + x) * 4;
    return [bgra[i + 2]!, bgra[i + 1]!, bgra[i]!];
  };
  return { width, height, scale: width / (await p.boundingBox())!.width, at };
}

/** 第一段里黑的像素有多少：字画出来了多少。 */
async function inked(): Promise<number> {
  const { width, height, at } = await pixels();
  let count = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (at(x, y)[0] < 100) count++;
  return count;
}

test('点工具栏上的 A，选中的字换颜色、换底色，A 也变成那样；没有选中时，接着打的字（输入法也一样）用它；撤销；存好重新打开还在', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '颜色', '今天的海是灰蓝色的');
  await expect(button()).toHaveAttribute('title', '字的颜色和底色');

  await dragOver(r, '灰蓝色');
  await button().click();
  await expect(page.getByTestId('color-menu')).toHaveText(/字的颜色A{8}底色A{8}/);
  await expect(page.getByTestId('textColor-default')).toHaveClass(/on/);
  await expect(page.getByTestId('highlight-default')).toHaveClass(/on/);
  await page.getByTestId('textColor-blue').click();
  await expect(page.getByTestId('color-menu')).toHaveCount(0);
  await pick('highlight', 'yellow');
  expect(await look()).toBe('今天的海是[灰蓝色(blue)]yellow的');
  expect(await look('[data-testid="tb-color"]')).toBe('[A(blue)]yellow');
  await expect(doc(r).locator('.jp-color')).toHaveCSS('color', 'rgb(40, 100, 199)');
  await button().click();
  await expect(page.getByTestId('textColor-blue')).toHaveClass(/on/);
  await expect(page.getByTestId('highlight-yellow')).toHaveClass(/on/);
  await page.keyboard.press('Escape');

  // 光标挪到没有颜色的地方，A 又是默认的样子。选了颜色接着打：只有新打的字是这种颜色
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await expect.poll(() => look('[data-testid="tb-color"]')).toBe('A');
  await pick('textColor', 'red');
  await page.keyboard.type('，');
  const cdp = await page.context().newCDPSession(page);
  for (const text of ['hen', 'hen da']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp.send('Input.insertText', { text: '很大' });
  await expect.poll(() => look()).toBe('今天的海是[灰蓝色(blue)]yellow的，很大(red)');
  await pick('textColor', null);
  await page.keyboard.type('。');
  // 光标点进有底色的字中间，用输入法打：新的字也有底色
  await clickOn(r, '灰蓝色');
  await cdp.send('Input.imeSetComposition', { text: 'an', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.insertText', { text: '暗' });
  await expect.poll(() => look()).toMatch(/^今天的海是\[灰.*暗.*色\(blue\)\]yellow的，很大\(red\)。$/);
  await page.keyboard.press(`${MOD}+z`);
  await expect.poll(() => look()).toBe('今天的海是[灰蓝色(blue)]yellow的，很大(red)。');

  await save(r);
  await sendCommand(r, 'closeFile');
  await openFile(r);
  await expect.poll(() => look()).toBe('今天的海是[灰蓝色(blue)]yellow的，很大(red)。');
});

test('格式刷：颜色和底色跟着刷过去；样板没有的，刷过的也没有；清除格式都去掉', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  const painter = page.getByTestId('tb-painter');
  await writeArticle(r, '格式刷', '样板文字，目标文字，普通文字');
  await dragOver(r, '样板');
  await pick('textColor', 'red');
  await pick('highlight', 'green');
  await dragOver(r, '目标');
  await pick('textColor', 'purple');

  await dragOver(r, '样板');
  await painter.click();
  await dragOver(r, '目标文字');
  await expect(painter).not.toHaveClass(/on/);
  expect(await look()).toBe('[样板(red)]green文字，[目标文字(red)]green，普通文字');

  // 双击刷子连着刷，刷的是没有颜色的格式：拖过去、点一下一个词，颜色都没了
  await dragOver(r, '普通');
  await painter.dblclick();
  await dragOver(r, '目标文字');
  await clickOn(r, '样板');
  await page.keyboard.press('Escape');
  expect(await look()).toBe('样板文字，目标文字，普通文字');

  await page.keyboard.press(`${MOD}+z`);
  expect(await look()).toBe('[样板(red)]green文字，目标文字，普通文字');
  await dragOver(r, '样板文字');
  await page.getByTestId('tb-clear').click();
  expect(await look()).toBe('样板文字，目标文字，普通文字');
});

test('深浅两种界面里都看得清；连着几行的底色中间没有缝，也不盖住上一行的字', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '样子', '');

  /** 正文整个换成这几段。 */
  const write = (paragraphs: { text: string; fontFamily?: string; textColor?: ColorName; highlight?: ColorName }[]): Promise<void> =>
    doc(r).evaluate((el, list) => {
      const { editor } = el as HTMLElement & { editor: { commands: { setContent(content: unknown): boolean } } };
      const marks = ({ fontFamily, textColor, highlight }: (typeof list)[number]) => [
        ...(fontFamily ? [{ type: 'textStyle', attrs: { fontFamily } }] : []),
        ...(textColor ? [{ type: 'textColor', attrs: { color: textColor } }] : []),
        ...(highlight ? [{ type: 'highlight', attrs: { color: highlight } }] : []),
      ];
      editor.commands.setContent({ type: 'doc', content: list.map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p.text, marks: marks(p) }] })) });
    }, paragraphs);

  // 每一种字的颜色和纸比、默认的字和每一种底色比，明暗差多少倍（印刷体的字一般要求 4.5 倍，大一点的 3 倍）
  await write(COLOR_NAMES.flatMap((name) => [{ text: '字', textColor: name }, { text: '底', highlight: name }]));
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const contrasts = await doc(r).evaluate((el) => {
      const canvas = new OffscreenCanvas(1, 1).getContext('2d')!;
      const light = (css: string): number => {
        canvas.fillStyle = css;
        canvas.fillRect(0, 0, 1, 1);
        const [red, green, blue] = [...canvas.getImageData(0, 0, 1, 1).data].map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue! + 0.05;
      };
      const ratio = (a: string, b: string): number => Math.max(light(a), light(b)) / Math.min(light(a), light(b));
      const paper = getComputedStyle(el.closest('.page')!).backgroundColor;
      const text = getComputedStyle(el).color;
      return {
        text: [...el.querySelectorAll('.jp-color')].map((e) => ratio(getComputedStyle(e).color, paper)),
        highlight: [...el.querySelectorAll('.jp-highlight')].map((e) => ratio(/\((color\(.*?\)|rgba?\(.*?\))/.exec(getComputedStyle(e).backgroundImage)![1]!, text)),
      };
    });
    expect(contrasts.text).toHaveLength(COLOR_NAMES.length);
    expect(Math.min(...contrasts.text), colorScheme).toBeGreaterThan(4);
    expect(Math.min(...contrasts.highlight), colorScheme).toBeGreaterThan(5);
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // 查找标出的字落在黄底上，标记也是黄的：每一处都描着边，不只是当前那一处
  await write([{ text: '海边，海浪', highlight: 'yellow' }]);
  await page.keyboard.press(`${MOD}+f`);
  await expect(page.getByTestId('find-input')).toBeFocused();
  await page.keyboard.type('海');
  await expect(doc(r).locator('.jp-find')).toHaveCount(2);
  for (const mark of await doc(r).locator('.jp-find').all()) await expect(mark).toHaveCSS('box-shadow', /1px$/);
  await page.keyboard.press('Escape');

  // 默认字体和每一款自带的字体，各写一段折成好几行的字：字先不画，看底色；再画上，数一数黑的有多少，和没有底色时一样多
  const text = 'gypsy, jumping quickly 海边的风很大'.repeat(9);
  const fonts = [undefined, ...BUNDLED_FONTS.map((font) => font.value)];
  for (const zoom of [100, 110]) {
    for (const fontFamily of fonts) {
      const where = `${fontFamily ?? '默认字体'}，${zoom}%`;
      await write([{ text, fontFamily, highlight: 'yellow' }]);
      await page.evaluate(() => document.fonts.ready);
      await doc(r).evaluate((el) => (el.style.webkitTextFillColor = 'transparent'));
      const { height, scale, at } = await pixels();
      // 靠左的一条，从第二行看到倒数第二行（头一行上面、末一行下面露着纸）：蓝色的多少处处一样。露着白的地方会多出几十，叠深了的会少几十
      const blues = Array.from({ length: Math.floor(height - 60 * scale) }, (_, i) => at(Math.round(4 * scale), Math.round(30 * scale) + i)[2]);
      expect(Math.max(...blues) - Math.min(...blues), where).toBeLessThan(4);
      expect(blues[0], where).toBeLessThan(200);

      await doc(r).evaluate((el) => (el.style.webkitTextFillColor = ''));
      const over = await inked();
      await write([{ text, fontFamily }]);
      const plain = await inked();
      expect(plain, where).toBeGreaterThan(1000);
      expect(over / plain, where).toBeGreaterThan(0.99);
    }
    await sendCommand(r, 'zoomIn');
  }
});

test('复制出去带着色值，Word 认得；从 Word、网页粘贴来的颜色，“带格式”时换成最接近的一种，正文自己的黑字白底不算', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '剪贴板', '红字黄底，普通');
  await dragOver(r, '红字黄底');
  await pick('textColor', 'red');
  await pick('highlight', 'yellow');
  await page.keyboard.press(`${MOD}+a`);
  const html = await doc(r).evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/html');
  });
  expect(html).toMatch(/ color: rgb\(201, 55, 44\)/);
  expect(html).toMatch(/background-color: rgb\(255, 243, 179\)/);

  const paste = async (markup: string, text: string): Promise<void> => {
    await page.keyboard.press(`${MOD}+a`);
    await doc(r).evaluate(
      (el, clip) => {
        const data = new DataTransfer();
        data.setData('text/html', clip.markup);
        data.setData('text/plain', clip.text);
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      },
      { markup, text },
    );
  };
  // 换掉的是有颜色的字，所以先清掉：粘贴成纯文本的，跟着被换掉的那些字
  await page.getByTestId('tb-clear').click();
  await paste(html, '');
  expect(await look()).toBe('红字黄底，普通');
  await page.getByTestId('paste-rich').click();
  expect(await look()).toBe('[红字黄底(red)]yellow，普通');

  await page.keyboard.press(`${MOD}+a`);
  await page.getByTestId('tb-clear').click();
  await paste(
    `<p class="MsoNormal" style="color: windowtext; background: white"><span style="color:#C00000">深红</span><span style="color:black">黑的</span><span style="background:yellow;mso-highlight:yellow">荧光笔</span></p>
     <p style="color: rgb(51, 51, 51); background-color: rgb(255, 255, 255)">网页<span style="color: blue">蓝的<span style="color: rgb(51, 51, 51)">里面又是黑的</span></span><code style="background-color: rgba(129, 139, 152, 0.3)">代码</code><a href="https://example.com" style="color: rgb(9, 105, 218)">链<span style="color: #0969da">接</span></a></p>`,
    '深红黑的荧光笔\n\n网页蓝的里面又是黑的代码链接',
  );
  expect(await look()).toBe('深红黑的荧光笔网页蓝的里面又是黑的代码链接');
  await page.getByTestId('paste-rich').click();
  expect(await look()).toBe('深红(red)黑的[荧光笔]yellow网页蓝的(blue)里面又是黑的[代码]gray链接'); // 网页上的链接只有字，颜色也不要
});

test('历史版本的预览里也有颜色；回收站里的文章，A 是灰的；英文界面', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;
  await writeArticle(r, 'Colors', 'a red word', 'Diary');
  await expect(button()).toHaveAttribute('title', 'Text Color and Highlight');
  // 工具栏排得下一行；编辑区最窄时两行
  const bar = page.getByTestId('toolbar');
  expect((await bar.boundingBox())!.height).toBeLessThan(48);
  await dragOver(r, 'red');
  await button().click();
  await expect(page.getByTestId('color-menu')).toHaveText(/Text ColorA{8}HighlightA{8}/);
  await expect(page.getByTestId('textColor-red')).toHaveAttribute('title', 'Red');
  await expect(page.getByTestId('highlight-default')).toHaveAttribute('title', 'No Highlight');
  await page.getByTestId('textColor-red').click();
  await save(r);
  await dragOver(r, 'red');
  await pick('textColor', null);
  await save(r);
  expect(await look()).toBe('a red word');

  await sendCommand(r, 'showHistory'); // 打开就是上一版
  await expect(page.locator('.history-doc .jp-doc')).toHaveText('a red word');
  expect(await look('.history-doc .jp-doc')).toBe('a red(red) word');
  await page.keyboard.press('Escape');

  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 700));
  await expect.poll(async () => (await bar.boundingBox())!.height).toBeGreaterThan(48);
  expect((await bar.boundingBox())!.height).toBeLessThan(76);

  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await page.getByTestId('article-row').click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await expect(button()).toBeDisabled();
});
