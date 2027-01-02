/**
 * 粘贴在真实应用里：真实的剪贴板和 ⌘V、光标下面的“纯文本 / 带格式”怎么出来、怎么换、怎么收起、画在哪儿，
 * 输入法正在组字时粘贴，在列表里、往下很长的正文里粘贴，网页上套着表格的表格和随机拼出来的网页内容，英文界面。
 * 规则本身（什么算格式、哪里有空行、什么时候还能改）见 tests/renderer/paste.test.ts；
 * 网页、Word 来的各种格式见 misc.e2e.ts，粘贴到表格、题注、消息里见 figures.e2e.ts、chat.e2e.ts。
 */

import { expect, test } from '@playwright/test';
import { createFile, doc, DOC_END, launch, menuLabels, MOD, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const options = () => r.page.getByTestId('paste-options');
const rich = () => r.page.getByTestId('paste-rich');
const plain = () => r.page.getByTestId('paste-plain');

/** 正文的 HTML，不带默认的对齐方式。 */
const html = (): Promise<string> => doc(r).evaluate((el) => el.innerHTML.replaceAll(' style="text-align: justify;"', ''));

/** 剪贴板上有这两份，粘贴（不碰系统剪贴板）。 */
const paste = (markup: string, text: string): Promise<void> =>
  doc(r).evaluate(
    (el, clip) => {
      const data = new DataTransfer();
      if (clip.markup) data.setData('text/html', clip.markup);
      data.setData('text/plain', clip.text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    },
    { markup, text },
  );

/** 把这两份放上系统剪贴板。 */
const copyOutside = (markup: string, text: string): Promise<void> =>
  r.app.evaluate(
    async ({ clipboard, ClipboardItem }, clip) => {
      await clipboard.write([new ClipboardItem({ 'text/html': clip.markup, 'text/plain': clip.text })]);
    },
    { markup, text },
  );

test('⌘V：只有文字，跟着光标处的格式；点光标下面的“带格式”就在原处换，还能换回来；接着写、挪开光标、按 Esc 就收起；撤销一步步回去', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '粘贴', '开头：');
  await copyOutside('<p style="text-align: center"><b>粗</b>体</p>', '粗体\n\n');
  await page.keyboard.press(`${MOD}+v`);
  await expect(plain()).toHaveClass('on');
  expect(await html()).toBe('<p>开头：粗体</p>');

  await rich().click();
  await expect(rich()).toHaveClass('on');
  expect(await html()).toBe('<p>开头：<strong>粗</strong>体</p>');
  await expect(doc(r)).toBeFocused();
  await plain().click();
  expect(await html()).toBe('<p>开头：粗体</p>');
  await rich().click();
  await page.keyboard.type('，接着写');
  await expect(options()).toHaveCount(0);
  await expect(doc(r)).toHaveText('开头：粗体，接着写');
  for (const want of ['<strong>粗</strong>体', '粗体', '<strong>粗</strong>体', '粗体', '']) {
    await page.keyboard.press(`${MOD}+z`);
    expect(await html()).toBe(`<p>开头：${want}</p>`);
  }
  await expect(options()).toHaveCount(0);

  await page.keyboard.press(`${MOD}+v`);
  await expect(options()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options()).toHaveCount(0);
  await page.keyboard.press(`${MOD}+v`);
  await expect(options()).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(options()).toHaveCount(0);
  // 离开正文就不显示，回来还在
  await page.keyboard.press(DOC_END);
  await page.keyboard.press(`${MOD}+v`);
  await expect(options()).toBeVisible();
  await page.getByTestId('title-input').focus();
  await expect(options()).toHaveCount(0);
  await doc(r).evaluate((el) => (el as HTMLElement).focus());
  await expect(options()).toBeVisible();
  // 换一篇文章，就没有了
  await writeArticle(r, '另一篇', '');
  await expect(options()).toHaveCount(0);

  // 在这个软件里复制、粘贴：同样只有文字；没有格式可带的，不出来
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('加粗');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('普通');
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press(`${MOD}+c`);
  await page.keyboard.press(DOC_END);
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${MOD}+v`);
  await expect.poll(html).toBe('<p><strong>加粗</strong>普通</p><p>加粗普通</p>');
  await rich().click();
  expect(await html()).toBe('<p><strong>加粗</strong>普通</p><p><strong>加粗</strong>普通</p>');
  await page.keyboard.press('Enter');
  await paste('', '只有纯文字');
  await expect(doc(r).locator('p').last()).toHaveText('只有纯文字');
  await expect(options()).toHaveCount(0);

  await save(r);
  const edit = await r.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((i) => i.label === '编辑')!.submenu!.items.map((i) => i.label));
  expect(edit.filter((label) => label.startsWith('粘贴'))).toEqual(['粘贴', '粘贴引用']);
});

test('网页上的一段：空行按网页上真有的算；在列表里一行一项；带着格式是原来的列表', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '清单', '');
  await page.keyboard.type('- 甲');
  await page.keyboard.press('Enter');
  // 浏览器给的两份就是这样的
  const page1 = ['<meta charset="utf-8"><p>第一段</p><p><br></p><p>第二段</p><ul><li>一<ul><li>二</li></ul></li></ul>', '第一段\n\n\n\n第二段\n\n一\n二'] as const;
  await paste(...page1);
  expect(await doc(r).locator('li').allTextContents()).toEqual(['甲', '第一段', '第二段', '一', '二']);
  await sendCommand(r, 'undo');
  await page.keyboard.press('Backspace'); // 空着的一项：回到列表外面
  await expect(doc(r).locator('li')).toHaveCount(1);
  await paste(...page1);
  await expect(doc(r).locator('> p')).toHaveText(['第一段', '', '第二段', '一', '二']);
  await rich().click();
  await expect(doc(r).locator('> p')).toHaveText(['第一段', '', '第二段']);
  await expect(doc(r).locator('> ul').last().locator('li li')).toHaveText('二');
});

test('空行一行不多、一行不少：同样的一句出现好几次，每次后面空几行各算各的；各家写空行的办法不一样，都认得；从一段里复制的几行，中间不多出空行；拖进来的纯文字也一样', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '歌词', '');
  const cases = [
    ['<p>副歌</p><p><br></p><p>副歌</p><p>完</p>', '副歌\n\n\n\n副歌\n\n完', ['副歌', '', '副歌', '完']],
    ['<b style="font-weight:normal"><p>甲</p><br /><p>乙</p><br /><!--x--><br /><p>丙</p></b>', '甲\n\n乙\n\n\n丙', ['甲', '', '乙', '', '', '丙']], // 谷歌文档
    ['<div>甲</div><br><div><span>乙</span></div>', '甲\n\n乙', ['甲', '', '乙']], // VS Code
    ['<!--StartFragment--><div>甲<br></div><div><br></div><div>乙</div><!--EndFragment-->', '甲\n\n乙', ['甲', '', '乙']], // Gmail
    ['<p><span>甲<br></span></p><p><span><br></span></p><section><br></section><p><span>乙</span></p>', '甲\n\n\n\n\n乙', ['甲', '', '', '乙']], // 公众号
  ] as const;
  for (const [html, text, want] of cases) {
    await paste(`<meta charset="utf-8">${html.replace('甲', '<b>甲</b>').replace('副歌', '<b>副歌</b>')}`, text);
    await expect(doc(r).locator('> p')).toHaveText([...want]);
    await rich().click();
    await expect(doc(r).locator('> p')).toHaveText([...want]);
    await expect(doc(r).locator('br:not(.ProseMirror-trailingBreak)')).toHaveCount(0); // 空行就是空行，里面没有换行
    await sendCommand(r, 'undo');
    await sendCommand(r, 'undo');
  }

  // 从一段里复制的几行，浏览器给的外面没有套段落
  await paste('<meta charset="utf-8"><span>甲</span><br><span>乙</span><br><br><span>丙</span>', '甲\n乙\n\n丙');
  await expect(doc(r).locator('> p')).toHaveText(['甲', '乙', '', '丙']);
  await rich().click();
  await expect(doc(r).locator('> p')).toHaveCount(1);
  await expect(doc(r).locator('br:not(.ProseMirror-trailingBreak)')).toHaveCount(3);

  // 从别的软件里拖进来的纯文字，空行也还在
  await sendCommand(r, 'undo');
  await sendCommand(r, 'undo');
  await doc(r).evaluate((el) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', '甲\n\n乙');
    const { left, top } = el.querySelector('p')!.getBoundingClientRect();
    el.dispatchEvent(new DragEvent('drop', { dataTransfer, clientX: left + 1, clientY: top + 5, bubbles: true, cancelable: true }));
  });
  await expect(doc(r).locator('> p')).toHaveText(['甲', '', '乙']);
});

test('网页上的表格里又有表格、列表，或者带着标题（邮件的版面常这样）：带格式的一个字不少，外面的表格不拆开，后面的字不会成了题注', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '套着的表格', '开头');
  const back = async (): Promise<void> => {
    await sendCommand(r, 'undo');
    await sendCommand(r, 'undo');
    await expect(doc(r)).toHaveText('开头');
  };
  await paste('<table><tr><td>一<table><tr><td>二</td><td>三</td></tr></table>四<ul><li>五</li></ul></td><td>六</td></tr></table>', '一二三四五六');
  await rich().click();
  // 还是一张一行两格的表格：里面那张的一行、列表的一项，各是外面那一格里的一段
  await expect(doc(r).locator('table')).toHaveCount(1);
  await expect(doc(r).locator('td').first().locator('p')).toHaveText(['一', '二 三', '四', '五']);
  await expect(doc(r).locator('td').last()).toHaveText('六');
  await expect(doc(r).locator('figcaption')).toHaveText('');
  await back();
  // 标题是表格前面的一段
  await paste('<table><caption>一</caption><tr><td>二</td><td>三</td></tr><tr><td>四</td><td>五</td></tr></table>', '一\n二\t三\n四\t五');
  await rich().click();
  await expect(doc(r).locator('> p').first()).toHaveText('开头一');
  await expect(doc(r).locator('td')).toHaveText(['二', '三', '四', '五']);
  await back();
  // 只有一格的表格是排版用的：要的是里面那一张
  await paste('<table><tr><td><table><tr><td>一</td><td>二</td></tr><tr><td>三</td><td>四</td></tr></table></td></tr></table>', '一\t二\n三\t四');
  await rich().click();
  await expect(doc(r).locator('table')).toHaveCount(1);
  await expect(doc(r).locator('td')).toHaveText(['一', '二', '三', '四']);
});

test('粘贴到表格的格子里，放不成一格对一格的，也不把原来的表格拆开：后面还跟着字的表格、右下角是上下合并的一格的表格、别的编辑器里格子中有列表的表格', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '行程', '');
  await r.page.getByTestId('tb-table').click();
  await r.page.getByTestId('grid-2-2').click();
  await r.page.keyboard.type('上午');
  const cells = doc(r).locator('td, th');
  const first = cells.first().locator('p');
  const back = async (): Promise<void> => {
    await sendCommand(r, 'undo');
    await expect(cells).toHaveText(['上午', '', '', '']);
  };
  // 后面还跟着字：只有文字，写在这一格里；改成带格式，那张表格是另外一张，放在下面
  await paste('<table><tr><td>甲</td><td>乙</td></tr></table><span>后面的话</span>', '甲\t乙\n后面的话');
  await expect(first).toHaveText(['上午甲 乙', '后面的话']);
  await expect(doc(r).locator('table')).toHaveCount(1);
  await rich().click();
  await expect(cells).toHaveText(['上午', '', '', '', '甲', '乙']);
  await expect(doc(r).locator('figcaption')).toHaveText(['', '']);
  await expect(doc(r).locator('> p').first()).toHaveText('后面的话');
  await sendCommand(r, 'undo');
  await back();
  // 右下角是上下合并的一格（Excel 里常有）：一格一段，都写在这一格里
  await paste('<table><tr><td><b>甲</b></td><td rowspan="2">乙</td></tr><tr><td>丙</td></tr></table>', '甲\t乙\n丙');
  await expect(first).toHaveText(['上午', '甲', '乙', '丙']);
  await expect(doc(r).locator('strong')).toHaveCount(0);
  await back();
  // 用同一种编辑器的网页，看上去和这个软件里复制的一样，可是它的格子里能有列表：照样一格对一格
  await paste('<table data-pm-slice="1 1 []"><tr><td><ul><li>甲</li><li>乙</li></ul></td><td>丙</td></tr></table>', '甲\n乙\t丙');
  await expect(first).toHaveText(['甲', '乙']);
  await expect(cells).toHaveText(['甲乙', '丙', '', '']);
});

/**
 * 随机拼一份网页上的内容：表格（套着表格、带标题、左右和上下合并的格子、各行格子不一样多），格子里有列表、横线、小标题、引用块、散字、链接、图片、空行。
 * 每个字只用一次（从“一”往后数），好核对一个不少、先后不变。
 */
function randomPage(seed: number): string {
  let code = 0x4e00;
  seed = Math.imul(seed, 2654435761) >>> 0; // 种子一个挨一个的，拼出来的也要很不一样
  const rand = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = <T>(...of: T[]): T => of[Math.floor(rand() * of.length)]!;
  const word = (): string => String.fromCharCode(code++);
  const inline = (): string => pick(word, word, () => `<b>${word()}</b>`, () => `<a href="https://example.com/">${word()}</a>`, () => `${word()}<br>${word()}`, () => `${word()}<img alt="图">${word()}`)();
  const list = (depth: number): string => `<ol>${[1, 2].map(() => `<li>${inline()}${depth < 2 && rand() < 0.3 ? list(depth + 1) : ''}</li>`).join('')}</ol>`;
  const cell = (depth: number): string =>
    pick(inline, inline, () => `<p>${inline()}</p><p>${inline()}</p>`, () => (depth < 2 ? `${inline()}${table(depth + 1)}${inline()}` : inline()), () => `${inline()}${list(depth)}${inline()}`, () => `<h3>${inline()}</h3>${inline()}<hr><blockquote>${inline()}</blockquote>`, () => '', () => `<div><br></div><div>${inline()}</div>`)();
  const table = (depth: number): string => {
    const row = (): string => `<tr>${Array.from({ length: pick(1, 2, 2, 3) }, () => `<td${pick('', '', '', ' colspan="2"', ' rowspan="2"')}>${cell(depth)}</td>`).join('')}</tr>`;
    return `<table>${rand() < 0.3 ? `<caption>${inline()}</caption>` : ''}${Array.from({ length: pick(1, 2, 3) }, row).join('')}</table>`;
  };
  const block = (): string => pick(() => table(0), () => table(0), () => `<p>${inline()}</p>`, () => `<div>${inline()}</div>`, inline, () => list(0), () => '<hr>')();
  return Array.from({ length: pick(1, 2, 3) }, block).join('');
}

test('随便什么样的网页内容，粘贴（再改成带格式）、从别的软件拖进哪儿（一段话、列表、名字、消息、题注、格子）：每个字都在、先后不变，原有的字一个不动，原有的物体不拆开，撤销就回去', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '随便', '');
  // 多试一些：PASTE_SEEDS=500 PASTE_START=1000 npx playwright test tests/e2e/paste.e2e.ts -g 随便
  const pages = Array.from({ length: Number(process.env.PASTE_SEEDS ?? 40) }, (_, i) => randomPage(Number(process.env.PASTE_START ?? 1) + i));
  test.setTimeout(90_000 + pages.length * 400);
  const failures = await doc(r).evaluate(async (el, pages) => {
    type Node = { isTextblock: boolean; content: { size: number }; children: Node[]; textContent: string; check(): void; eq(other: Node): boolean; descendants(f: (node: Node, pos: number) => boolean): void };
    type Editor = {
      schema: { nodeFromJSON(json: unknown): Node };
      view: { state: { doc: Node; tr: { replaceWith(from: number, to: number, content: unknown): { setMeta(key: string, value: unknown): unknown } } }; dispatch(tr: unknown): void; coordsAtPos(pos: number): { left: number; top: number; bottom: number } };
      commands: { setTextSelection(pos: number): void; undo(): void };
    };
    const { editor } = el as unknown as { editor: Editor };
    const { schema, view } = editor;
    const block = (type: string, text = ''): object => ({ type, ...(text && { content: [{ type: 'text', text }] }) });
    const cell = (text: string): object => ({ type: 'tableCell', content: [block('paragraph', text)] });
    // 原有的字都是字母。粘贴进去的格子是一格对一格地顶替，所以放到的是右下角那一格，只有它里面的字（OP）会换掉
    const base = schema.nodeFromJSON({
      type: 'doc',
      content: [
        block('paragraph', 'AB'),
        { type: 'bulletList', content: [{ type: 'listItem', content: [block('paragraph', 'CD')] }] },
        { type: 'figure', content: [{ type: 'chat', content: [block('chatName', 'EF'), block('chatMessage', 'GH')] }, block('caption', 'IJ')] },
        { type: 'figure', content: [{ type: 'table', content: [{ type: 'tableRow', content: [cell('KL'), cell('OP')] }] }, block('caption', 'MN')] },
      ],
    });
    const reset = (): void => view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, base.content).setMeta('addToHistory', false));
    reset();
    const start = view.state.doc;
    const places: number[] = [];
    start.descendants((node, pos) => {
      if (node.isTextblock && node.textContent !== 'KL') places.push(pos + 1 + Math.min(1, node.content.size)); // 两个字中间
      return !node.isTextblock;
    });
    const letters = (text: string, old: boolean): string => [...text].filter((ch) => (old ? /[A-Z]/.test(ch) : ch >= '一')).join('');
    /** 正文现在有什么不对。source：放进来的字该是这些，照这个先后。 */
    const wrong = (source: string): string[] => {
      const now = view.state.doc;
      const found: string[] = [];
      try {
        now.check();
      } catch {
        found.push('正文坏了');
      }
      if (letters(now.textContent, false) !== letters(source, false)) found.push(`放进来的字成了“${letters(now.textContent, false)}”`);
      if (!['ABCDEFGHIJKLOPMN', 'ABCDEFGHIJKLMN'].includes(letters(now.textContent, true))) found.push('原有的字变了');
      if (['EFGHIJ', 'KLOPMN'].some((own) => now.children.filter((node) => [...own].some((ch) => node.textContent.includes(ch))).length !== 1)) found.push('原有的物体拆开了');
      return found;
    };
    const failures: string[] = [];
    let switched = 0;
    for (const html of pages) {
      // 浏览器会给这份内容配上的纯文字，和里面的字在页面上的先后
      const box = document.body.appendChild(document.createElement('div'));
      box.innerHTML = html;
      const [text, order] = [box.innerText, box.textContent!];
      box.remove();
      for (const at of places) {
        for (const how of ['paste', 'drop'] as const) {
          editor.commands.setTextSelection(at);
          const data = new DataTransfer();
          data.setData('text/html', html);
          data.setData('text/plain', text);
          const { left, top, bottom } = view.coordsAtPos(at);
          el.dispatchEvent(how === 'paste' ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: data, clientX: left, clientY: (top + bottom) / 2, bubbles: true, cancelable: true }));
          await new Promise((done) => setTimeout(done)); // 那两个按钮下一刻才画出来；编辑器里也有几样东西只在这一次粘贴、拖放的处理过程中有效
          const found = wrong(how === 'paste' ? text : order);
          const rich = how === 'paste' ? document.querySelector<HTMLElement>('[data-testid="paste-rich"]') : null;
          if (rich) {
            rich.click();
            switched++;
            found.push(...wrong(order).map((what) => `带格式，${what}`));
            editor.commands.undo();
          }
          editor.commands.undo();
          if (!view.state.doc.eq(start)) found.push('撤销不回去');
          if (found.length) failures.push(`${how} 到 ${at}：${found.join('，')}　${html}`);
          if (found.length) reset();
        }
      }
    }
    return switched ? failures : ['一次都没有点到“带格式”'];
  }, pages);
  expect(failures).toEqual([]);
});

test('带格式：苹果的软件、Excel 把格式写在自带的样式表里，也跟过来；字上自己写着的优先，链接的样子不要', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '样式表', '');
  const css = 'p.p1 {text-align: center; color: #ff0000} span.s1 {text-decoration: underline} p.p1 {color: #0000ff} a {text-decoration: underline}';
  await paste(
    `<html><head><style><!-- ${css} --></style></head><body><p class="p1">标题</p><p class="p1" style="text-align: right">第一<span class="s1">段</span><a href="https://a.com">链接</a></p></body></html>`,
    '标题\n第一段链接',
  );
  await rich().click();
  const lines = doc(r).locator('> p');
  await expect(lines).toHaveText(['标题', '第一段链接']);
  expect(await lines.evaluateAll((els) => els.map((el) => getComputedStyle(el).textAlign))).toEqual(['center', 'right']);
  expect(await lines.first().locator('.jp-color').getAttribute('style')).toContain('--c: #2864c7'); // 排在后面的那条规则说了算：蓝的
  await expect(doc(r).locator('u')).toHaveText('段');
  await sendCommand(r, 'undo');
  await sendCommand(r, 'undo');

  await paste('<html><head><style><!--td {color:black; font-weight:400} .xl65 {font-weight:700}--></style></head><body><table><tr><td class=xl65>项目</td><td>花费</td></tr></table></body></html>', '项目\t花费');
  await rich().click();
  await expect(doc(r).locator('td strong')).toHaveText('项目');
});

test('两个按钮紧跟在光标下面，不伸到编辑区外面，跟着正文滚动；粘贴的内容很长，也在看得见的地方；窗口再窄、放大到 300% 也一样', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '位置', '写到这一行靠右的地方再粘贴，看看放不放得下');
  /** 按钮离光标多远，是不是整个在编辑区里看得见。 */
  const where = () =>
    page.evaluate(() => {
      type Root = HTMLElement & { editor: { view: { state: { selection: { head: number } }; coordsAtPos(pos: number): { left: number; bottom: number } } } };
      const { view } = document.querySelector<Root>('.page-body .jp-doc')!.editor;
      const caret = view.coordsAtPos(view.state.selection.head);
      const box = document.querySelector('.paste-options')!.getBoundingClientRect();
      const area = document.querySelector('.editor-scroll')!.getBoundingClientRect();
      return {
        below: Math.round(box.top - caret.bottom),
        beside: box.left <= caret.left + 1,
        inside: box.left >= area.left && box.right <= area.right && box.top >= area.top && box.bottom <= area.bottom,
        noSideScroll: document.querySelector('.editor-scroll')!.scrollWidth <= document.querySelector('.editor-scroll')!.clientWidth,
      };
    });
  const right = { below: 6, beside: true, inside: true, noSideScroll: true };
  await paste('<b>粗</b>', '粗');
  await expect.poll(where).toEqual(right);
  await paste('<b>体</b>', '体'); // 接着再粘贴一个字，正文的大小没有变：也跟过去
  await expect.poll(where).toEqual(right);

  // 很长的内容：光标在最后，按钮也看得见；往回滚，它跟着正文走
  const lines = Array.from({ length: 80 }, (_, i) => `第 ${i} 行`);
  await paste(`<b>${lines.join('<br>')}</b>`, lines.join('\n'));
  await expect.poll(where).toEqual(right);
  await page.getByTestId('editor-scroll').evaluate((el) => (el.scrollTop -= 60));
  await expect.poll(async () => (await where()).below).toBe(6);
  await rich().click();
  await expect.poll(where).toEqual(right);

  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 700));
  await expect.poll(async () => (await where()).below).toBe(6); // 窗口变窄，正文重新折行：还在光标下面
  for (let i = 0; i < 9; i++) await sendCommand(r, 'zoomIn');
  await expect(page.getByTestId('zoom-value')).toHaveText('300%');
  await expect.poll(async () => (await where()).below).toBe(6);
  await page.keyboard.type('。右边');
  await paste('<i>斜</i>', '斜');
  await expect.poll(where).toEqual(right);
});

test('输入法正在组字时粘贴：组字不断，选好的字在原处，粘贴的还是只有文字', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '输入法', '前面，后面');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
  const cdp = await page.context().newCDPSession(page);
  const compose = async (before: string, after: string, text: string, put: () => Promise<void>): Promise<void> => {
    await cdp.send('Input.imeSetComposition', { text: before, selectionStart: before.length, selectionEnd: before.length });
    await put();
    await cdp.send('Input.imeSetComposition', { text: after, selectionStart: after.length, selectionEnd: after.length });
    await cdp.send('Input.insertText', { text });
  };
  await compose('ni', 'ni hao', '你好', () => paste('<p style="text-align: center"><b>粗体</b></p>', '粗体'));
  await expect.poll(html).toBe('<p>前面你好粗体，后面</p>');
  await page.keyboard.press(DOC_END);
  await compose('z', 'zai jian', '再见', () => paste('<p><b>第一行</b></p><p>第&lt;二&gt;行</p>', '第一行\n\n第<二>行'));
  await expect.poll(html).toBe('<p>前面你好粗体，后面再见第一行</p><p>第&lt;二&gt;行</p>');
  // 这个软件里复制的，走的是 ⌘V 那条路（真的剪贴板）：也只有文字。不拦的话，浏览器把剪贴板上带格式的那一份原样塞进来
  await copyOutside('<p data-pm-slice="1 1 []" style="text-align: center"><strong>这里的</strong></p>', '这里的');
  await compose('h', 'hao', '好', async () => {
    await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.paste());
    await expect(doc(r)).toContainText('这里的');
  });
  await expect.poll(html).toBe('<p>前面你好粗体，后面再见好这里的第一行</p><p>第&lt;二&gt;行</p>');
});

test('英文界面', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  await writeArticle(r, 'Pasting', 'Before: ', 'Diary');
  await paste('<b>bold</b>', 'bold');
  await expect(options()).toHaveText('Plain TextWith Formatting');
  await expect(options()).toHaveAttribute('aria-label', 'Paste as');
  expect(await menuLabels(r)).toContain('Edit');
});
