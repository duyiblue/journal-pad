/**
 * 物体（图片、表格）在真实应用里：插入（对话框、粘贴、拖进来、HEIC 照片，放好之前的标记）、点选、题注、对齐、拖角改大小、键盘、全选，
 * 表格（Tab、表格菜单、右键菜单、拖列线、选中整个表格），复制粘贴，保存再打开（图片一字节不差），
 * 磁盘上没有明文、崩溃恢复，历史版本的预览，只读，窄窗口和放大。
 * 规则本身（放在哪儿、对齐、表格操作、异步插入的各种交错）见 tests/renderer/figures.test.ts。
 */

import { expect, test, type Locator } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { chmod, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { clickWindowClose, createFile, doc, launch, MOD, openFile, save, sendCommand, windowCount, writeArticle, writePng, type Running } from './helpers';

let r: Running;
let r2: Running | undefined;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(async () => {
  await r.cleanup();
  await r2?.cleanup();
  r2 = undefined;
});

const HOME = process.platform === 'darwin' ? 'Meta+ArrowLeft' : 'Home';
const END = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End';

/** 一张渐变色的 PNG（天空、海、沙滩），写在这次测试的临时目录里。 */
async function photo(run: Running, name = '海边.png', width = 480, height = 320): Promise<{ path: string; bytes: Buffer }> {
  const path = join(run.dir, name);
  const bytes = await writePng(path, width, height, (x, y) => {
    const t = y / height;
    if (t < 0.5) return [120 + Math.round(80 * t), 170 + Math.round((60 * x) / width), 230];
    if (t < 0.8) return [30, 90 + Math.round((60 * x) / width), 150 + ((x * y) % 7)];
    return [220, 200 - ((x + y) % 5), 150];
  });
  return { path, bytes };
}

/** 正文最外层的大样：“p:文字”“image[题注]”“table2x3[题注]”。 */
function blocks(run: Running): Promise<string[]> {
  return doc(run).evaluate((el) =>
    [...el.children]
      .filter((child) => !child.classList.contains('ProseMirror-gapcursor'))
      .map((child) => {
        if (child.tagName === 'P') return `p:${child.textContent}`;
        if (child.tagName === 'FIGURE') {
          const caption = child.querySelector(':scope > figcaption')?.textContent ?? '';
          const table = child.querySelector('table');
          return table ? `table${table.rows.length}x${table.rows[0]?.cells.length}[${caption}]` : `image[${caption}]`;
        }
        return child.tagName;
      }),
  );
}

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[] };

/** 正文里各张图片在文件里的 id，按出现的先后。 */
async function imageIds(run: Running): Promise<string[]> {
  const json = await doc(run).evaluate((el) => (el as unknown as { pmViewDesc: { node: { toJSON(): Json } } }).pmViewDesc.node.toJSON());
  const out: string[] = [];
  const walk = (n: Json): void => {
    if (n.type === 'image') out.push(String(n.attrs?.src));
    for (const c of n.content ?? []) walk(c);
  };
  walk(json);
  return out;
}

/** 主进程里存着的这张图片：格式和字节。 */
async function stored(run: Running, id: string): Promise<{ type: string; bytes: Buffer }> {
  const res = await run.page.evaluate(async (imageId) => {
    const bridge = (window as unknown as { journalPad: { invoke(m: string, a: unknown[]): Promise<{ value: { type: string; bytes: Uint8Array } }> } }).journalPad;
    const { value } = await bridge.invoke('getImage', [imageId]);
    return { type: value.type, hex: Array.from(value.bytes, (b) => b.toString(16).padStart(2, '0')).join('') };
  }, id);
  return { type: res.type, bytes: Buffer.from(res.hex, 'hex') };
}

/** 等第 index 张图片显示出来，返回它的像素大小。 */
async function shown(run: Running, index = 0): Promise<{ width: number; height: number }> {
  const img = doc(run).locator('.jp-image img').nth(index);
  await expect(img).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  return img.evaluate((el: HTMLImageElement) => ({ width: el.naturalWidth, height: el.naturalHeight }));
}

/** 用鼠标拖：按下、分几步挪过去、松开。 */
async function drag(run: Running, from: { x: number; y: number }, dx: number): Promise<void> {
  const { mouse } = run.page;
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move(from.x + dx / 2, from.y, { steps: 4 });
  await mouse.move(from.x + dx, from.y, { steps: 4 });
  await mouse.up();
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

const width = async (locator: Locator): Promise<number> => Math.round((await locator.boundingBox())!.width);

/** 光标在第一段里，移到它的开头。字刚打上去就按，编辑器会把光标放回来；页面报告光标挪动又慢一拍：按到编辑器自己的选区真的到了那里。 */
async function toStart(run: Running): Promise<void> {
  type Root = HTMLElement & { editor: { state: { selection: { from: number } } } };
  await expect
    .poll(async () => {
      await run.page.keyboard.press(HOME);
      return doc(run).evaluate((el) => (el as Root).editor.state.selection.from);
    })
    .toBe(1);
}

/** 从“插入图片”对话框放一张图片进来。 */
async function insertPhoto(run: Running, path: string): Promise<void> {
  await run.queueImages([path]);
  await run.page.getByTestId('tb-image').click();
}

/** 用输入法打字：先是一串拼音（组合态），再上屏汉字。 */
async function inputMethod(run: Running): Promise<(pinyin: string[], text: string) => Promise<void>> {
  const cdp = await run.page.context().newCDPSession(run.page);
  return async (pinyin, text) => {
    for (const p of pinyin) await cdp.send('Input.imeSetComposition', { text: p, selectionStart: p.length, selectionEnd: p.length });
    await cdp.send('Input.insertText', { text });
  };
}

/** 复制选中的内容，看剪贴板上会是什么（不动系统的剪贴板）。 */
function copy(run: Running): Promise<{ html: string; text: string }> {
  return doc(run).evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return { html: data.getData('text/html'), text: data.getData('text/plain') };
  });
}

// ---------------------------------------------------------------------------

test('图片：从对话框放进来（光标处分段），点一下选中，写题注，对齐，拖角改大小、双击复原，保存再打开一字节不差', async () => {
  const { page } = r;
  await writeArticle(r, '周末', '上午去了海边。下午下起了雨。');
  for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowLeft');
  const { path, bytes } = await photo(r);
  await insertPhoto(r, path);
  await expect.poll(() => blocks(r)).toEqual(['p:上午去了海边。', 'image[]', 'p:下午下起了雨。']);
  expect(await shown(r)).toEqual({ width: 480, height: 320 });
  // 光标在后半段开头：接着写的就是原来光标后面那些字
  await page.keyboard.type('后来');
  await expect.poll(() => blocks(r)).toEqual(['p:上午去了海边。', 'image[]', 'p:后来下午下起了雨。']);

  // 点图片：选中整个物体，四个角上有把手，下面露出“添加题注”
  const figure = doc(r).locator('.jp-figure');
  const image = doc(r).locator('.jp-image');
  await image.click();
  await expect(figure).toHaveClass(/ProseMirror-selectednode/);
  await expect(figure.locator('.jp-handle:visible')).toHaveCount(4);
  const caption = figure.locator('figcaption');
  await expect(caption).toBeVisible();
  await expect(caption).toHaveAttribute('data-placeholder', '添加题注');
  await caption.click();
  await page.keyboard.type('傍晚的海边');
  await expect.poll(() => blocks(r)).toEqual(['p:上午去了海边。', 'image[傍晚的海边]', 'p:后来下午下起了雨。']);

  // 对齐：选中它，点“左对齐”；“两端对齐”是灰的
  await image.click();
  await expect(page.getByTestId('tb-align-justify')).toBeDisabled();
  await page.getByTestId('tb-align-left').click();
  await expect(figure).toHaveAttribute('data-align', 'left');
  await expect(page.getByTestId('tb-align-left')).toHaveClass(/on/);

  // 拖右下角往左 100 像素：宽度从 480 变成 380（靠左的，左边不动），高度按比例
  await drag(r, await center(figure.locator('.jp-handle-se')), -100);
  await expect.poll(() => width(image)).toBe(380);
  expect(Math.round((await image.boundingBox())!.height)).toBe(Math.round((380 * 320) / 480));
  // 双击把手：回到原大小；撤销一次：又回到 380
  await image.click();
  await figure.locator('.jp-handle-se').dblclick();
  await expect.poll(() => width(image)).toBe(480);
  await sendCommand(r, 'undo');
  await expect.poll(() => width(image)).toBe(380);

  await save(r);
  await sendCommand(r, 'closeFile');
  await expect(page.locator('.welcome')).toBeVisible();
  await openFile(r);
  await page.getByTestId('article-row').first().click();
  await expect.poll(() => blocks(r)).toEqual(['p:上午去了海边。', 'image[傍晚的海边]', 'p:后来下午下起了雨。']);
  expect(await shown(r)).toEqual({ width: 480, height: 320 });
  const [id] = await imageIds(r);
  expect((await stored(r, id!)).bytes.equals(bytes)).toBe(true);
  await expect(figure).toHaveAttribute('data-align', 'left');
  expect(await width(image)).toBe(380);
});

test('光标在二级列表项中间：图片、表格、聊天记录都放得进去，列表从光标处断开，每一项还是原来的第几级；撤销一步就回去', async () => {
  const { page } = r;
  await writeArticle(r, '周末', '- 周六');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.type('去海边');
  await page.keyboard.press('Enter');
  await page.keyboard.type('吃饭');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press(HOME);
  await page.keyboard.press('ArrowRight');
  /** 一项一项列出来，前面有几个“•”就是第几级；物体是“图”。 */
  const outline = (): Promise<string> =>
    doc(r).evaluate((el) => {
      const lines = [...el.querySelectorAll('li > p, figure')].map((line) => {
        let level = 0;
        for (let li = line.closest('li'); li; li = li.parentElement!.closest('li')) level++;
        return line.tagName === 'FIGURE' ? '图' : '•'.repeat(level) + line.textContent;
      });
      return lines.join(' ');
    });
  const before = '•周六 ••去海边 ••吃饭';
  const after = '•周六 ••去 图 • ••海边 ••吃饭';
  expect(await outline()).toBe(before);

  await insertPhoto(r, (await photo(r)).path);
  await expect.poll(outline).toBe(after);
  await page.keyboard.type('看'); // 光标在后半段的开头
  await expect.poll(outline).toBe('•周六 ••去 图 • ••看海边 ••吃饭');
  await sendCommand(r, 'undo');
  await sendCommand(r, 'undo');
  await expect.poll(outline).toBe(before);

  await page.getByTestId('tb-table').click();
  await page.getByTestId('grid-2-2').click();
  await expect.poll(outline).toBe(after);
  await sendCommand(r, 'undo');
  await expect.poll(outline).toBe(before);

  await sendCommand(r, 'insertChat');
  await expect.poll(outline).toBe(after);
  await sendCommand(r, 'undo');
  await expect.poll(outline).toBe(before);
});

test('“正在放入图片…”落在写着提示的空行里（空白文章、空着的题注）：提示先让开，两行字不叠在一起；不放了，提示又回来', async () => {
  const { page } = r;
  const marker = doc(r).locator('.jp-pending');
  /** 这一行此刻画出来的提示；没画是 null。 */
  const hint = (line: Locator): Promise<string | null> =>
    line.evaluate((el) => (getComputedStyle(el, '::before').content === 'none' ? null : el.getAttribute('data-placeholder')));

  // 新建一篇（新文件里先要建第一个类别）：标题、正文都空着，正文第一行写着“在这里开始写…”
  await page.getByTestId('new-article').click();
  await page.getByTestId('prompt-input').fill('日记');
  await page.getByTestId('prompt-ok').click();
  await expect(page.getByTestId('title-input')).toBeFocused();
  const first = doc(r).locator('p').first();
  await expect.poll(() => hint(first)).toBe('在这里开始写…');
  // 到正文里点“插入图片”，对话框开着、还没选：标记已经在光标处，提示让开
  await first.click();
  await r.holdMessages(true);
  await page.getByTestId('tb-image').click();
  await expect(marker).toHaveText('正在放入图片…');
  expect(await hint(first)).toBeNull();
  // 取消：标记没了，提示回来
  await r.queueImages([]);
  await expect(marker).toHaveCount(0);
  await expect.poll(() => hint(first)).toBe('在这里开始写…');

  // 再点一次，这回选一张：放进来以后文章不空了，也就没有提示了
  const { path } = await photo(r);
  await page.getByTestId('tb-image').click();
  await expect(marker).toHaveCount(1);
  expect(await hint(first)).toBeNull();
  await r.queueImages([path]);
  await shown(r);
  expect(await blocks(r)).toEqual(['image[]', 'p:']);
  expect(await hint(doc(r).locator('p').last())).toBeNull();

  // 光标在空着的题注里点“插入图片”：标记在题注里，“添加题注”也让开
  await doc(r).locator('.jp-image').click();
  const caption = doc(r).locator('figcaption');
  await caption.click();
  await expect.poll(() => hint(caption)).toBe('添加题注');
  await page.getByTestId('tb-image').click();
  await expect(caption.locator('.jp-pending')).toHaveCount(1);
  expect(await hint(caption)).toBeNull();
  await r.queueImages([]);
  await expect(marker).toHaveCount(0);
  await expect.poll(() => hint(caption)).toBe('添加题注');
  await r.holdMessages(false);
});

test('键盘：方向键碰到物体先选中它，再按一下进去、出来；回车在它下面另起一段；退格在题注开头什么都不做，在下一段开头先选中物体', async () => {
  const { page } = r;
  await writeArticle(r, '键盘', '上面');
  const { path } = await photo(r);
  await insertPhoto(r, path);
  await expect.poll(() => blocks(r)).toEqual(['p:上面', 'image[]', 'p:']);
  await page.keyboard.type('下面');
  const figure = doc(r).locator('.jp-figure');
  const selected = (): Promise<boolean> => figure.evaluate((el) => el.classList.contains('ProseMirror-selectednode'));

  // 从“下面”往上：先选中物体，再往上就到了“上面”的末尾
  await page.keyboard.press('ArrowUp');
  await expect.poll(selected).toBe(true);
  await page.keyboard.press('ArrowUp');
  await expect.poll(selected).toBe(false);
  await page.keyboard.type('！');
  // 往下：先选中，再按一下进到题注里写字；再往下出来，到“下面”（题注是居中的：往下落到“下面”这一行同样靠右的地方，也就是行末）
  await page.keyboard.press('ArrowDown');
  await expect.poll(selected).toBe(true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('题注');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('·');
  await expect.poll(() => blocks(r)).toEqual(['p:上面！', 'image[题注]', 'p:下面·']);

  // 题注开头按退格：什么都不变
  await figure.locator('figcaption').click();
  await page.keyboard.press(HOME);
  await page.keyboard.press('Backspace');
  await expect.poll(() => blocks(r)).toEqual(['p:上面！', 'image[题注]', 'p:下面·']);

  // 选中物体按回车：在它下面另起一段
  await doc(r).locator('.jp-image').click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('新的一段');
  await expect.poll(() => blocks(r)).toEqual(['p:上面！', 'image[题注]', 'p:新的一段', 'p:下面·']);

  // 物体下面那一段的开头按退格：先选中物体，再按一次才删掉它（连同题注）；撤销一次就回来
  await page.keyboard.press(HOME);
  await page.keyboard.press('Backspace');
  await expect.poll(selected).toBe(true);
  await page.keyboard.press('Backspace');
  await expect.poll(() => blocks(r)).toEqual(['p:上面！', 'p:新的一段', 'p:下面·']);
  await sendCommand(r, 'undo');
  await expect.poll(() => blocks(r)).toEqual(['p:上面！', 'image[题注]', 'p:新的一段', 'p:下面·']);
});

test('双击、三击图片和点一下一样，从头到尾选中的都是它：接着按退格，删掉的是它，不是上面的字；甩开它也不会选上一截文字', async () => {
  const { page } = r;
  const { mouse } = page;
  await writeArticle(r, '双击', '上面');
  await insertPhoto(r, (await photo(r)).path);
  await expect.poll(() => blocks(r)).toEqual(['p:上面', 'image[]', 'p:']);
  await page.keyboard.type('下面');
  const figure = doc(r).locator('.jp-figure');
  const image = figure.locator('.jp-image');
  for (const clickCount of [2, 3]) {
    await image.click();
    await expect(figure).toHaveClass(/ProseMirror-selectednode/);
    await page.waitForTimeout(600); // 不和这一下连成一串
    // 记下有没有一刻不是选中的：外框和把手会闪一下
    const lost = await figure.evaluateHandle((el) => {
      const seen: string[] = [];
      new MutationObserver(() => el.classList.contains('ProseMirror-selectednode') || seen.push(el.className)).observe(el, { attributeFilter: ['class'] });
      return seen;
    });
    if (clickCount === 2) await image.dblclick({ delay: 60 });
    else await image.click({ clickCount, delay: 60 });
    await expect(figure).toHaveClass(/ProseMirror-selectednode/);
    expect(await lost.jsonValue()).toEqual([]);
    await page.keyboard.press('Backspace');
    await expect.poll(() => blocks(r)).toEqual(['p:上面', 'p:下面']);
    await sendCommand(r, 'undo');
    await expect.poll(() => blocks(r)).toEqual(['p:上面', 'image[]', 'p:下面']);
  }

  // 图片旁边的空白处也没有词可选：双击和点一下一样，接着按退格什么都不删
  const row = (await figure.boundingBox())!;
  await mouse.dblclick(row.x + 8, row.y + 40, { delay: 60 });
  await page.keyboard.press('Backspace');
  // 按住图片猛地甩开：编辑器没当成拖走，那也只是放下一个光标
  const from = await center(image);
  await mouse.move(from.x, from.y);
  await mouse.down();
  await mouse.move(from.x, row.y + row.height + 20, { steps: 2 });
  await mouse.up();
  expect(await page.evaluate(() => getSelection()!.toString())).toBe('');
  // 拿着格式刷双击，最后选中的也是它
  await page.waitForTimeout(600); // 不和刚才那一下连成一串
  await page.getByTestId('tb-painter').dblclick();
  await image.dblclick({ delay: 60 });
  await expect(figure).toHaveClass(/ProseMirror-selectednode/);
  expect(await blocks(r)).toEqual(['p:上面', 'image[]', 'p:下面']);
});

test('按住物体旁边的空白拖它，光标本来就在它的题注、格子里也一样：连题注一起挪过去，撤销一步就回来；拖到别的软件里，写的是它的字', async () => {
  const { page } = r;
  const { mouse } = page;
  await writeArticle(r, '拖走', '上面');
  await insertPhoto(r, (await photo(r)).path);
  await shown(r);
  await page.getByTestId('tb-table').click();
  await page.getByTestId('grid-2-2').click();
  await page.keyboard.type('周六');
  await page.keyboard.press('Tab');
  await page.keyboard.type('海边');
  const [image, table] = [doc(r).locator('.jp-figure').first(), doc(r).locator('.jp-figure').last()];
  // 表格本来和正文一样宽：拖窄一点，两边才有空白
  await table.hover();
  await table.locator('.jp-grip').click();
  await drag(r, await center(table.locator('.jp-handle-se')), -100);
  await image.locator('.jp-image').click();
  await image.locator('figcaption').click();
  await page.keyboard.type('题注');
  const before = ['p:上面', 'image[题注]', 'table2x2[]', 'p:'];
  await expect.poll(() => blocks(r)).toEqual(before);
  await page.waitForTimeout(600); // 下面的拖动和上面打的字分成两步撤销

  const dragged = await page.evaluateHandle(() => {
    const texts: string[] = [];
    window.addEventListener('dragstart', (e) => texts.push(e.dataTransfer!.getData('text/plain')));
    return texts;
  });
  /** 按住 figure 左边的空白，拖到最上面那一段的第一个字前面松开。 */
  const dragToTop = async (figure: Locator): Promise<void> => {
    const from = (await figure.boundingBox())!;
    const to = (await doc(r).locator(':scope > p').first().boundingBox())!;
    await mouse.move(from.x + 8, from.y + 30);
    await mouse.down();
    await mouse.move(from.x + 40, from.y + 10, { steps: 5 });
    await mouse.move(to.x + 2, to.y + to.height / 2, { steps: 5 });
    await mouse.up();
  };
  await dragToTop(image);
  await expect.poll(() => blocks(r)).toEqual(['image[题注]', 'p:上面', 'table2x2[]', 'p:']);
  await sendCommand(r, 'undo');
  await expect.poll(() => blocks(r)).toEqual(before);
  await table.getByText('海边').click();
  await dragToTop(table);
  await expect.poll(() => blocks(r)).toEqual(['table2x2[]', 'p:上面', 'image[题注]', 'p:']);
  await sendCommand(r, 'undo');
  await expect.poll(() => blocks(r)).toEqual(before);
  expect(await dragged.jsonValue()).toEqual(['题注', '周六\t海边\n\t']);

  // 光标在格子里，按住的是表格的边线：也拖得起来
  await table.getByText('海边').click();
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await table.locator('.jp-table').dispatchEvent('dragstart', { dataTransfer });
  expect(await dataTransfer.evaluate((data) => [...data.types])).toEqual(['text/html', 'text/plain']);
});

test('输入法：在空着的题注、表格的空格子里组合输入，拼音阶段不被打断，上屏的字落在原处，可以撤销', async () => {
  const { page } = r;
  await writeArticle(r, '输入法', '上面');
  const { path } = await photo(r);
  await insertPhoto(r, path);
  await shown(r);
  const compose = await inputMethod(r);

  // 图片的题注：空着的时候显示“添加题注”，第一个拼音字母一出来提示就没了——组合输入不能因此断掉
  await doc(r).locator('.jp-image').click();
  const caption = doc(r).locator('figcaption').first();
  await caption.click();
  await compose(['h', 'hai', 'hai bian'], '海边');
  await compose(['d', 'de', 'de ri luo'], '的日落');
  await expect(caption).toHaveText('海边的日落');
  await expect(caption).not.toHaveClass(/is-empty/);

  // 表格：光标在第一格（空的），组合输入；Tab 到下一格再来一次
  await doc(r).locator('p').last().click();
  await page.getByTestId('tb-table').click();
  await page.getByTestId('grid-2-2').click();
  await compose(['r', 'ri', 'ri qi'], '日期');
  await page.keyboard.press('Tab');
  await compose(['d', 'di', 'di dian'], '地点');
  await expect(doc(r).locator('th')).toHaveText(['日期', '地点']);

  // 表格的题注：光标在表格里时露着“添加题注”，点进去组合输入
  const tableCaption = doc(r).locator('figcaption').nth(1);
  await tableCaption.click();
  await compose(['x', 'xing', 'xing cheng'], '行程');
  await expect(tableCaption).toHaveText('行程');
  expect(await blocks(r)).toEqual(['p:上面', 'image[海边的日落]', 'table2x2[行程]', 'p:']);

  // 上屏的字可以撤销（不会撤出半截拼音）
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+z`);
  await expect(tableCaption).not.toHaveText(/[a-z]/);
  await expect(doc(r)).not.toContainText('xing');
});

test('全选：开头、末尾是图片、表格的，也整个选中；退格、回车清空，打中文换掉整篇，不留下拼音；撤销一步就回来', async () => {
  const { page } = r;
  const { keyboard } = page;
  const { path } = await photo(r);
  const compose = await inputMethod(r);
  const looks: [string[], () => Promise<void>][] = [
    [
      ['image[]', 'p:一句话'],
      async () => {
        await toStart(r);
        await insertPhoto(r, path);
      },
    ],
    [
      ['p:一句话', 'image[]'],
      async () => {
        await insertPhoto(r, path);
        await expect.poll(() => blocks(r)).toEqual(['p:一句话', 'image[]', 'p:']);
        await keyboard.press('Backspace'); // 图片下面的空行也去掉，它就是最后一样东西
      },
    ],
    [
      ['table3x3[]', 'p:一句话'],
      async () => {
        await toStart(r);
        await sendCommand(r, 'insertTable');
      },
    ],
  ];
  for (const [before, build] of looks) {
    await writeArticle(r, '全选', '一句话');
    await build();
    await expect.poll(() => blocks(r)).toEqual(before);
    await page.waitForTimeout(700); // 下面每一样都另算一步撤销
    for (const [pick, act, after] of [
      [() => sendCommand(r, 'selectAll'), () => keyboard.press('Backspace'), 'p:'],
      [() => keyboard.press(`${MOD}+a`), () => keyboard.press('Enter'), 'p:'],
      [() => sendCommand(r, 'selectAll'), () => compose(['x', 'xin', 'xin de'], '新的'), 'p:新的'],
    ] as const) {
      await doc(r).locator('p', { hasText: '一句话' }).click();
      await pick();
      await expect(page.getByTestId('word-count')).toHaveText('已选 3 / 3 字');
      await act();
      await expect.poll(() => blocks(r)).toEqual([after]);
      await sendCommand(r, 'undo');
      await expect.poll(() => blocks(r)).toEqual(before);
    }
  }
});

test('粘贴截图：放在光标处；拖进来的图片文件：放在松开鼠标的地方；剪贴板里有文字时照常粘贴文字', async () => {
  const { page } = r;
  await writeArticle(r, '截图', '第一段');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二段');
  const { bytes } = await photo(r, 'shot.png', 200, 100);
  /** 在页面里造一个装着这张图片文件的 DataTransfer（剪贴板、拖放用的都是它），可以再带上一段 HTML。 */
  const send = (event: 'paste' | 'drop', at?: { x: number; y: number }, html?: string): Promise<void> =>
    doc(r).evaluate(
      (el, { hex, event, at, html }) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)))], 'shot.png', { type: 'image/png' }));
        if (html) {
          data.setData('text/html', html);
          data.setData('text/plain', '网页上的一句话');
        }
        el.dispatchEvent(
          event === 'paste'
            ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
            : new DragEvent('drop', { dataTransfer: data, clientX: at!.x, clientY: at!.y, bubbles: true, cancelable: true }),
        );
      },
      { hex: bytes.toString('hex'), event, at, html },
    );

  // 光标在“第一段”末尾，粘贴一张截图
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press(END);
  await send('paste');
  await expect.poll(() => blocks(r)).toEqual(['p:第一段', 'image[]', 'p:', 'p:第二段']);
  expect(await shown(r)).toEqual({ width: 200, height: 100 });

  // 拖一张图片进来，松开在“第二段”的开头
  const box = (await doc(r).locator('p', { hasText: '第二段' }).boundingBox())!;
  await send('drop', { x: box.x + 2, y: box.y + box.height / 2 });
  await expect.poll(() => blocks(r)).toEqual(['p:第一段', 'image[]', 'p:', 'image[]', 'p:第二段']);
  // 同一张图只存一份
  const ids = await imageIds(r);
  expect(ids[0]).toBe(ids[1]);

  // 剪贴板里既有图片又有文字（比如从网页上复制了一段图文）：照常粘贴文字，网页上的图片不要
  await doc(r).locator('p', { hasText: '第二段' }).click();
  await page.keyboard.press(END);
  await send('paste', undefined, '<p>网页上的一句话<img src="https://example.com/a.png"></p>');
  await expect.poll(() => blocks(r)).toEqual(['p:第一段', 'image[]', 'p:', 'image[]', 'p:第二段网页上的一句话']);

  // 别处来的表格（网页、电子表格）：改成带格式，是一个表格物体，标题行还是标题行；格子里的图片不要
  await doc(r).evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/html', '<table><tr><th>日期</th><th>地点</th></tr><tr><td>周六<img src="x.png"></td><td colspan="1">海边</td></tr></table>');
    data.setData('text/plain', '日期\t地点\n周六\t海边');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.getByTestId('paste-rich').click();
  await expect.poll(() => blocks(r)).toContain('table2x2[]');
  expect(await doc(r).locator('th').allTextContents()).toEqual(['日期', '地点']);
  expect(await doc(r).locator('td').allTextContents()).toEqual(['周六', '海边']);
});

test('HEIC 照片：显示的是另外转的 JPEG（很宽的缩到 2560），存着的是原图；保存、重新打开之后，“图片另存为”给回来的一字节不差', async () => {
  test.skip(process.platform !== 'darwin', '只有 macOS 上能转换 HEIC');
  const { page } = r;
  await writeArticle(r, '照片', '');
  const toHeic = async (name: string, width: number, height: number): Promise<string> => {
    const { path } = await photo(r, `${name}.png`, width, height);
    const heic = join(r.dir, `${name}.HEIC`);
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', path, '--out', heic], { stdio: 'ignore' });
    return heic;
  };
  const small = await toHeic('IMG_0001', 600, 400);
  await insertPhoto(r, small);
  expect(await shown(r)).toEqual({ width: 600, height: 400 });
  await insertPhoto(r, await toHeic('IMG_0002', 3200, 1600));
  expect(await shown(r, 1)).toEqual({ width: 2560, height: 1280 });
  const [id] = await imageIds(r);
  const { type, bytes } = await stored(r, id!);
  expect(type).toBe('image/jpeg');
  expect(bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');

  await save(r);
  await sendCommand(r, 'closeFile');
  await expect(page.locator('.welcome')).toBeVisible();
  await openFile(r);
  await page.getByTestId('article-row').first().click();
  expect(await shown(r)).toEqual({ width: 600, height: 400 });
  const out = join(r.dir, '存出来的.heic');
  await r.queueImageSave(out);
  await doc(r).locator('.jp-image').first().click();
  await sendCommand(r, 'saveImage');
  await expect.poll(async () => (await readFile(out).catch(() => Buffer.alloc(0))).equals(await readFile(small))).toBe(true);
});

test('一次放进很多张大图片：都显示得出来；之后改一个字再保存，文件里的图片原封不动', async () => {
  const { page } = r;
  await writeArticle(r, '旅行', '一路上拍的。');
  const paths: string[] = [];
  for (let i = 0; i < 12; i++) paths.push((await photo(r, `${i}.png`, 900 + i, 700)).path);
  await r.queueImages(paths);
  await page.getByTestId('tb-image').click();
  await expect.poll(async () => (await blocks(r)).filter((b) => b.startsWith('image')).length, { timeout: 15_000 }).toBe(12);
  await save(r);
  const first = await readFile(r.file());
  const { birthtimeMs } = await stat(r.file());
  /** 文件头里记着的图片区长度（见 docs/FILE_FORMAT.md）。 */
  const area = (file: Buffer): Buffer => file.subarray(80, 80 + file.readUInt32BE(76) * 65536);
  expect(area(first).length).toBeGreaterThan(12 * 65536 - 1);
  await doc(r).locator('p').first().click();
  await page.keyboard.press(END);
  await page.keyboard.type('又写了一句。');
  await save(r);
  const second = await readFile(r.file());
  expect(second.equals(first)).toBe(false);
  expect(area(second).equals(area(first))).toBe(true);
  // 新文件是从旧文件克隆来的，不是把图片重新写了一遍：创建时间跟着旧文件
  if (process.platform === 'darwin') expect((await stat(r.file())).birthtimeMs).toBe(birthtimeMs);
  expect(await readdir(join(r.userData, 'recovery')).catch(() => [])).toEqual([]);
  expect(await shown(r, 0)).toEqual({ width: 900, height: 700 });
});

test('表格：选几行几列插入，Tab 到下一格、最后一格 Tab 加一行；表格菜单和右键菜单；拖列线；点左上角选中整个表格再删掉', async () => {
  const { page } = r;
  await writeArticle(r, '表格', '安排');
  await page.getByTestId('tb-table').click();
  await page.getByTestId('grid-2-3').hover();
  await expect(page.getByTestId('grid-size')).toHaveText('2 行 × 3 列');
  await page.getByTestId('grid-2-3').click();
  await expect.poll(() => blocks(r)).toEqual(['p:安排', 'table2x3[]', 'p:']);
  for (const text of ['日期', '地点', '天气', '周六', '海边', '晴']) {
    await page.keyboard.type(text);
    await page.keyboard.press('Tab');
  }
  // 最后一格按 Tab：加了一行，光标在新一行的第一格
  await page.keyboard.type('周日');
  await expect.poll(() => blocks(r)).toEqual(['p:安排', 'table3x3[]', 'p:']);
  const cells = (): Promise<string[]> => doc(r).locator('td, th').allTextContents();
  expect(await cells()).toEqual(['日期', '地点', '天气', '周六', '海边', '晴', '周日', '', '']);
  await expect(doc(r).locator('th')).toHaveCount(3);

  // 光标在表格里时，工具栏的表格按钮是表格菜单：在左侧插入列
  await page.getByTestId('tb-table').click();
  await page.getByTestId('table-columnLeft').click();
  expect(await cells()).toEqual(['', '日期', '地点', '天气', '', '周六', '海边', '晴', '', '周日', '', '']);
  await sendCommand(r, 'undo');
  expect(await cells()).toEqual(['日期', '地点', '天气', '周六', '海边', '晴', '周日', '', '']);

  // 右键点在格子上：菜单里有表格的那些操作（标题行打着勾）
  await doc(r).locator('td', { hasText: '海边' }).click({ button: 'right' });
  const menu = (await r.menus()).at(-1)!;
  expect(menu.map((i) => i.label)).toEqual(
    expect.arrayContaining(['剪切', '复制', '粘贴', '在上方插入行', '在下方插入行', '删除行', '删除列', '合并单元格', '拆分单元格', '标题行', '删除表格']),
  );
  expect(menu.find((i) => i.label === '标题行')).toMatchObject({ checked: true, command: 'table:headerRow' });
  expect(menu.find((i) => i.label === '合并单元格')).toMatchObject({ enabled: false });
  await sendCommand(r, menu.find((i) => i.label === '删除行')!.command!);
  expect(await cells()).toEqual(['日期', '地点', '天气', '周日', '', '']);

  // 拖第一、二列之间的线往右 60 像素：第一列变宽，第二列变窄，表格总宽不变，文字一个没动
  const table = doc(r).locator('.jp-table table');
  const total = await width(table);
  const cols = (): Promise<number[]> => doc(r).locator('.jp-table col').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().width)));
  const before = await cols();
  const first = (await doc(r).locator('th').first().boundingBox())!;
  await drag(r, { x: first.x + first.width, y: first.y + first.height / 2 }, 60);
  // （列宽按百分比存一位小数，画出来可能差一个像素）
  await expect.poll(async () => Math.abs((await cols())[0]! - (before[0]! + 60))).toBeLessThanOrEqual(1);
  expect(Math.abs((await cols())[1]! - (before[1]! - 60))).toBeLessThanOrEqual(1);
  expect(await width(table)).toBe(total);
  expect(await cells()).toEqual(['日期', '地点', '天气', '周日', '', '']);

  // 左上角的小方块：选中整个表格（连同题注），按退格就整个删掉
  await doc(r).locator('.jp-table').hover();
  await doc(r).locator('.jp-grip').click();
  await expect(doc(r).locator('.jp-figure')).toHaveClass(/ProseMirror-selectednode/);
  await page.keyboard.press('Backspace');
  await expect.poll(() => blocks(r)).toEqual(['p:安排', 'p:']);
});

test('回收站里的文章：图片选得中、能另存为，没有把手；表格改不了；右键菜单里只有不改内容的几项', async () => {
  const { page } = r;
  await writeArticle(r, '旧照片', '看');
  const { path, bytes } = await photo(r);
  await insertPhoto(r, path);
  await shown(r);
  await page.getByTestId('tb-table').click();
  await page.getByTestId('grid-2-2').click();
  await save(r);
  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();

  // 一按下就选中了，按着的时候也一直是
  const figure = doc(r).locator('.jp-figure').first();
  await doc(r).locator('.jp-image').hover();
  await page.mouse.down();
  await page.waitForTimeout(150);
  expect(await figure.getAttribute('class')).toContain('ProseMirror-selectednode');
  await page.mouse.up();
  await expect(figure).toHaveClass(/ProseMirror-selectednode/);
  await expect(doc(r).locator('.jp-handle:visible')).toHaveCount(0);
  await doc(r).locator('.jp-image').click({ button: 'right' });
  const menu = (await r.menus()).at(-1)!;
  expect(menu.find((i) => i.label === '剪切')).toMatchObject({ enabled: false });
  expect(menu.find((i) => i.label === '粘贴')).toMatchObject({ enabled: false });
  const out = join(r.dir, '存出来的.png');
  await r.queueImageSave(out);
  await sendCommand(r, menu.find((i) => i.label === '图片另存为…')!.command!);
  await expect.poll(() => readFile(out).then((b) => b.equals(bytes), () => false)).toBe(true);

  // 表格：右键菜单里没有表格的操作，工具栏的图片、表格按钮是灰的
  await doc(r).locator('td').first().click({ button: 'right' });
  expect((await r.menus()).at(-1)!.some((i) => i.label === '在上方插入行')).toBe(false);
  await expect(page.getByTestId('tb-table')).toBeDisabled();
  await expect(page.getByTestId('tb-image')).toBeDisabled();
});

test('回收站里的文章也能全选了复制：开头的图片也在内；焦点还在左边的列表上也行', async () => {
  const { page } = r;
  await writeArticle(r, '旧照片', '一句话');
  await toStart(r);
  await insertPhoto(r, (await photo(r)).path);
  await expect.poll(() => blocks(r)).toEqual(['image[]', 'p:一句话']);
  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await page.keyboard.press(`${MOD}+a`);
  await expect(page.getByTestId('word-count')).toHaveText('已选 3 / 3 字');
  expect(await page.evaluate(() => getSelection()!.toString())).toContain('一句话'); // 屏幕上也标出来了
  const { html, text } = await copy(r);
  expect(html).toContain('data-jp-image=');
  expect(text).toContain('一句话');
  // 接着点右键：选中的都还在，菜单里的“复制”复制的就是它
  await doc(r).getByText('一句话').click({ button: 'right' });
  await page.waitForTimeout(100); // 浏览器自己选了别的话，编辑器这时已经知道了
  expect((await copy(r)).html).toContain('data-jp-image=');
});

test('头尾都是图片的：全选了，真的复制、剪切、粘贴（不是模拟的事件）都作数；回收站里的也复制得到', async () => {
  const { page } = r;
  const real = (what: 'copy' | 'cut' | 'paste'): Promise<void> =>
    r.app.evaluate(({ BrowserWindow }, what) => BrowserWindow.getAllWindows()[0]!.webContents[what](), what);
  const pickAll = async (): Promise<void> => {
    await sendCommand(r, 'selectAll');
    await expect(page.getByTestId('word-count')).toHaveText('已选 3 / 3 字');
  };
  const { path } = await photo(r);
  await writeArticle(r, '头尾', '一句话');
  await insertPhoto(r, path);
  await expect.poll(() => blocks(r)).toEqual(['p:一句话', 'image[]', 'p:']);
  await page.keyboard.press('Backspace');
  await doc(r).getByText('一句话').click();
  await toStart(r);
  await insertPhoto(r, path);
  const all = ['image[]', 'p:一句话', 'image[]'];
  await expect.poll(() => blocks(r)).toEqual(all);

  await pickAll();
  await real('cut');
  await expect.poll(() => blocks(r)).toEqual(['p:']);
  await real('paste');
  await expect.poll(() => blocks(r)).toEqual(all);

  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await r.app.evaluate(({ clipboard }) => clipboard.writeText('原来的'));
  await pickAll();
  await real('copy');
  await page.getByTestId('nav-all').click();
  await writeArticle(r, '另一篇', '');
  await real('paste');
  await expect.poll(() => blocks(r)).toEqual(all);
  await r.app.evaluate(({ clipboard }) => clipboard.writeText('换掉'));
  await pickAll();
  await real('paste');
  await expect.poll(() => blocks(r)).toEqual(['p:换掉']);
});

test('复制粘贴：这个窗口里复制的物体粘贴回来，图片还在；剪贴板里的文字是题注；别处来的图片不跟过来', async () => {
  const { page } = r;
  await writeArticle(r, '复制', '开头');
  const { path } = await photo(r);
  await insertPhoto(r, path);
  await shown(r);
  await doc(r).locator('.jp-image').click();
  await doc(r).locator('figcaption').click();
  await page.keyboard.type('一张图');
  await doc(r).locator('.jp-image').click();
  const copied = await copy(r);
  expect(copied.text).toBe('一张图');
  expect(copied.html).toContain('data-jp-image=');
  const paste = (clip: { html: string; text: string }): Promise<void> =>
    doc(r).evaluate((el, c) => {
      const data = new DataTransfer();
      data.setData('text/html', c.html);
      data.setData('text/plain', c.text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, clip);
  await doc(r).locator('p', { hasText: '开头' }).click();
  await toStart(r);
  await paste(copied);
  await expect.poll(() => blocks(r)).toEqual(['image[一张图]', 'p:开头', 'image[一张图]', 'p:']);
  const ids = await imageIds(r);
  expect(ids[0]).toBe(ids[1]);
  await shown(r, 0);

  // 别的窗口复制来的图片（这个窗口没复制过它）：图片不跟过来，题注成为一段文字
  await paste({ html: copied.html.replace(/data-jp-image="[^"]*"/, 'data-jp-image="AAAAAAAAAAAAAAAAAAAAAA"'), text: copied.text });
  await expect.poll(() => blocks(r)).toContain('p:一张图');
  expect(await doc(r).locator('.jp-figure').count()).toBe(2);
});

test('复制了一张图片，它所在的文章永久删除、存了盘：粘贴、重做回来的当场就是“图片缺失”，不装作图片还在', async () => {
  const { page } = r;
  await writeArticle(r, '留下的', '开头');
  await writeArticle(r, '有图的', '');
  const { path } = await photo(r);
  await insertPhoto(r, path);
  await shown(r);
  await doc(r).locator('.jp-image').click();
  const copied = await copy(r);
  /** 粘贴。saving：先按下保存，同一拍里粘贴——保存已经把正文拿走了，图片是它写盘的那一会儿才放进来的。 */
  const paste = (saving = false): Promise<void> =>
    doc(r).evaluate(
      (el, { html, text, saving }) => {
        if (saving) window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
        const data = new DataTransfer();
        data.setData('text/html', html);
        data.setData('text/plain', text);
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      },
      { ...copied, saving },
    );
  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await r.queueAnswer(0);
  await page.getByTestId('empty-trash').click();
  await page.getByTestId('nav-all').click();
  await expect(page.getByTestId('title-input')).toHaveValue('留下的');
  await doc(r).locator('p').click();
  await page.keyboard.press(END);

  const image = doc(r).locator('.jp-image');
  await paste(true);
  await expect(image).toHaveClass(/missing/);
  await expect(image.locator('.jp-image-missing')).toBeVisible();
  await sendCommand(r, 'undo');
  await expect(image).toHaveCount(0);
  await sendCommand(r, 'redo');
  await expect(image).toHaveClass(/missing/);
  await paste();
  await expect(image).toHaveCount(2);
  await expect(image.last()).toHaveClass(/missing/);
  // 文件里确实没有它：保存、重新打开，还是这样
  await save(r);
  await sendCommand(r, 'closeFile');
  await openFile(r);
  await page.getByTestId('article-row').first().click();
  await expect(image).toHaveCount(2);
  await expect(image.first()).toHaveClass(/missing/);
});

test('网页来的内容粘贴、拖进物体里：列表在格子里是几段，在题注里是几行；表格放在物体后面；物体不会断开，每一样撤销一步就回去', async () => {
  const { page } = r;
  await writeArticle(r, '行程', '前面这段');
  await page.getByTestId('tb-table').click();
  await page.getByTestId('grid-2-2').click();
  await page.keyboard.type('日期');
  for (const text of ['地点', '周六', '海边']) {
    await page.keyboard.press('Tab');
    await page.keyboard.type(text);
  }
  const cell = doc(r).locator('td').last();
  const caption = doc(r).locator('figcaption');
  await caption.click();
  await page.keyboard.type('行程表');
  const before = ['p:前面这段', 'table2x2[行程表]', 'p:'];
  await expect.poll(() => blocks(r)).toEqual(before);

  /** 在这一块的第一个字后面粘贴，或者拖到那里松开。 */
  const put = (how: 'paste' | 'drop', at: Locator, html: string): Promise<void> =>
    at.evaluate(
      (block, { how, html }) => {
        type Root = HTMLElement & { editor: { view: { posAtDOM(node: Node, offset: number): number }; commands: { setTextSelection(pos: number): void } } };
        const root = block.closest('.ProseMirror') as Root;
        const text = document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()!;
        const first = document.createRange();
        first.setStart(text, 0);
        first.setEnd(text, 1);
        const { right, top, height } = first.getBoundingClientRect();
        const data = new DataTransfer();
        data.setData('text/html', html);
        if (how === 'paste') {
          root.editor.commands.setTextSelection(root.editor.view.posAtDOM(text, 1));
          root.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        } else {
          root.dispatchEvent(new DragEvent('drop', { dataTransfer: data, clientX: right, clientY: top + height / 2, bubbles: true, cancelable: true }));
        }
      },
      { how, html },
    );
  const list = '<ul><li>一</li><li>二</li></ul>';
  for (const how of ['paste', 'drop'] as const) {
    await put(how, cell, list);
    await expect(cell.locator('p')).toHaveText(['海一', '二边']);
    await put(how, caption, list);
    await expect.poll(() => caption.innerText()).toBe('行一\n二程表');
    await put(how, caption, '<table><tr><td>子</td><td colspan="100000000">丑</td></tr></table>'); // 离谱的列数：浏览器不当真，也不能让编辑器卡死
    await expect.poll(() => blocks(r)).toEqual(['p:前面这段', 'table2x2[行一二程表]', 'table1x2[]', 'p:']);
    for (let i = 0; i < 3; i++) await sendCommand(r, 'undo');
    await expect.poll(() => blocks(r)).toEqual(before);
    await expect(cell.locator('p')).toHaveText(['海边']);
  }
});

test('磁盘上没有明文；没保存就被强行杀掉：重新打开时连图片一起恢复', async () => {
  const { page } = r;
  await writeArticle(r, '崩溃之前', '这张照片还没保存。');
  await save(r);
  const { path, bytes } = await photo(r);
  await insertPhoto(r, path);
  await shown(r);
  const recovery = join(r.userData, 'recovery');
  // 图片放进来时就存在恢复目录里了；要等日志也写好（里面记着正文和图片的密钥），才算恢复得出来
  await expect
    .poll(async () => (await readdir(recovery).catch(() => [] as string[])).map((n) => n.split('.').pop()).sort(), { timeout: 8000 })
    .toEqual(['jpa', 'jpj']);
  const probe = bytes.subarray(Math.floor(bytes.length / 2), Math.floor(bytes.length / 2) + 48);
  for (const name of await readdir(recovery)) expect((await readFile(join(recovery, name))).includes(probe)).toBe(false);
  await r.kill();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await r2.page.getByTestId('recovery-apply').click();
  await r2.page.getByTestId('article-row').first().click();
  await expect.poll(() => blocks(r2!)).toEqual(['p:这张照片还没保存。', 'image[]', 'p:']);
  expect(await shown(r2)).toEqual({ width: 480, height: 320 });
  const [id] = await imageIds(r2);
  expect((await stored(r2, id!)).bytes.equals(bytes)).toBe(true);
  await save(r2);
  expect(await readdir(recovery).catch(() => [])).toEqual([]);
  expect((await readFile(r2.file())).includes(probe)).toBe(false);
  void page;
});

test('还没保存的图片一时读不出来：保存不成，说出原因，图片不会因此丢掉；读得出来之后照常存进去', async () => {
  test.skip(process.platform === 'win32', '依赖 POSIX 权限');
  await writeArticle(r, '两张图', '第一张存过了。');
  await insertPhoto(r, (await photo(r)).path);
  await shown(r);
  await save(r); // 文件里已经有一张图：文件开着，别处都是好的
  const second = await photo(r, '第二张.png', 300, 200);
  await insertPhoto(r, second.path);
  await shown(r, 1);
  const recovery = join(r.userData, 'recovery');
  const unsaved = async (): Promise<string[]> => (await readdir(recovery).catch(() => [] as string[])).filter((n) => n.endsWith('.jpa'));
  await expect.poll(unsaved).toHaveLength(1);
  const file = join(recovery, (await unsaved())[0]!);

  await chmod(file, 0);
  try {
    await r.page.keyboard.press(`${MOD}+s`);
    await expect.poll(async () => (await r.shownMessages()).map((m) => m.message)).toEqual(['保存没有成功']);
    expect((await r.shownMessages())[0]!.detail).toContain('没有读写权限');
    await expect(r.page.getByTestId('save-state')).toHaveClass(/dirty/);
    expect(await unsaved()).toHaveLength(1);
  } finally {
    await chmod(file, 0o600);
  }
  await save(r);
  expect(await unsaved()).toEqual([]); // 搬进文件里了
  expect((await stored(r, (await imageIds(r))[1]!)).bytes.equals(second.bytes)).toBe(true);
});

test('图片还没放好就关窗口：等它放进正文，照常问要不要保存；存了，重新打开图片在', async () => {
  const { page } = r;
  await writeArticle(r, '旅行', '今天的照片：');
  await save(r);
  // 量图片有多大（要解码）慢下来——真实情况：照片很大
  await page.evaluate(() => {
    const w = window as unknown as { __decoding: Promise<void>; __decoded: () => void };
    w.__decoding = new Promise<void>((res) => (w.__decoded = res));
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function (this: HTMLImageElement) {
      await w.__decoding;
      return decode.call(this);
    };
  });
  const { path, bytes } = await photo(r);
  await insertPhoto(r, path);
  await expect(doc(r).locator('.jp-pending')).toHaveCount(1); // “正在放入图片…”
  await r.queueAnswer(0); // “要保存吗”：保存
  await clickWindowClose(r);
  await page.waitForTimeout(400);
  // 以前：窗口这就关了，什么都没问，那张图片再也没有下文
  expect(await windowCount(r)).toBe(1);
  expect(await r.shownMessages()).toEqual([]);
  await page.evaluate(() => (window as unknown as { __decoded: () => void }).__decoded());
  await expect.poll(() => windowCount(r).catch(() => 0)).toBe(0);
  expect((await r.shownMessages()).map((m) => m.message)).toEqual(['“日记”有未保存的更改，要保存吗？']);
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect.poll(() => blocks(r2!)).toEqual(['p:今天的照片：', 'image[]', 'p:']);
  const [id] = await imageIds(r2);
  expect((await stored(r2, id!)).bytes.equals(bytes)).toBe(true);
});

test('历史版本的预览里照样显示图片', async () => {
  const { page } = r;
  await writeArticle(r, '有图', '第一版');
  const { path } = await photo(r);
  await insertPhoto(r, path);
  await shown(r);
  await save(r);
  await doc(r).locator('p', { hasText: '第一版' }).click();
  await page.keyboard.press(END);
  await page.keyboard.type('，改过了');
  await save(r);
  await page.getByTestId('open-history').click();
  const dlg = page.getByTestId('dlg-history');
  await dlg.locator('.history-item[data-kind="version"]').first().click();
  const img = dlg.locator('.history-doc .jp-image img');
  await expect(img).toHaveAttribute('src', /^blob:/);
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(480);
});

test('窄窗口、放大到 300%：图片和表格都不超出正文那一栏，页面不用横着滚', async () => {
  const { page } = r;
  await writeArticle(r, '宽的', '一段');
  const { path } = await photo(r, 'wide.png', 1600, 400);
  await insertPhoto(r, path);
  await shown(r);
  await page.getByTestId('tb-table').click();
  await page.getByTestId('grid-2-6').click();
  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 700));
  for (let i = 0; i < 9; i++) await page.getByTestId('zoom-in').click();
  await expect(page.getByTestId('zoom-value')).toHaveText('300%');
  const fits = await page.evaluate(() => {
    const column = document.querySelector('.page-body')!.getBoundingClientRect();
    const scroller = document.querySelector('.editor-scroll')!;
    const bodies = [...document.querySelectorAll('.jp-image, .jp-table')].map((el) => el.getBoundingClientRect());
    return {
      inside: bodies.every((b) => b.left >= column.left - 1 && b.right <= column.right + 1),
      noSideScroll: scroller.scrollWidth <= scroller.clientWidth,
    };
  });
  expect(fits).toEqual({ inside: true, noSideScroll: true });
});
