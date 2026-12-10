/**
 * 格式刷：在真实的应用里用鼠标操作——点刷子、拖过文字、单击一个词、双击连续刷、按 Esc 放下，
 * 以及菜单里的“复制格式 / 粘贴格式”。规则本身（取什么、刷到哪儿）的各种情形见 tests/renderer/painter.test.ts。
 */

import { expect, test } from '@playwright/test';
import { clickMenu, createFile, doc, launch, MOD, save, sendCommand, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const painter = (run: Running) => run.page.getByTestId('tb-painter');
const row = (run: Running, title: string) => run.page.getByTestId('article-row').filter({ hasText: title });

/** 正文里某段文字在屏幕上的位置：头、尾（各往里收一点，落点才稳）和这一行的半高处。 */
async function spot(run: Running, needle: string): Promise<{ left: number; right: number; mid: number; y: number }> {
  const box = await doc(run).evaluate((el, text) => {
    for (const p of el.querySelectorAll('p')) {
      const at = (p.textContent ?? '').indexOf(text);
      if (at < 0) continue;
      // 一段里格式不同的文字分在几个文本节点里：按“第几个字符”找到头尾各在哪个节点。
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let seen = 0;
      let started = false;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (!started && at < seen + length) {
          range.setStart(node, at - seen);
          started = true;
        }
        if (started && at + text.length <= seen + length) {
          range.setEnd(node, at + text.length - seen);
          const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
          const first = rects[0]!;
          const last = rects[rects.length - 1]!;
          return { left: first.left, right: last.right, top: first.top, bottom: first.bottom };
        }
        seen += length;
      }
    }
    return null;
  }, needle);
  if (!box) throw new Error(`正文里没有“${needle}”`);
  return { left: box.left + 1.5, right: box.right - 1.5, mid: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

/** 用鼠标从一段文字的头拖到尾（选中它）。 */
async function dragOver(run: Running, needle: string): Promise<void> {
  const { page } = run;
  const at = await spot(run, needle);
  await page.mouse.move(at.left, at.y);
  await page.mouse.down();
  await page.mouse.move(at.mid, at.y, { steps: 4 });
  await page.mouse.move(at.right, at.y, { steps: 4 });
  await page.mouse.up();
}

async function clickOn(run: Running, needle: string): Promise<void> {
  const at = await spot(run, needle);
  await run.page.mouse.click(at.mid, at.y);
}

/** 每一段的对齐方式。 */
const aligns = (run: Running): Promise<string[]> =>
  doc(run)
    .locator('p')
    .evaluateAll((ps) => ps.map((p) => getComputedStyle(p).textAlign));

/**
 * 一篇两段的文章：第一段 head 加粗、18 磅、居中；第二段 body 没有格式、左对齐。光标最后在第二段末尾。
 */
async function sample(run: Running, title: string, head: string, body: string): Promise<void> {
  const { page } = run;
  await writeArticle(run, title, '');
  await page.keyboard.press(`${MOD}+b`);
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('[data-size="18"]').first().click();
  await page.getByTestId('tb-align-center').click();
  await page.keyboard.type(head);
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${MOD}+b`);
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('.menu-item', { hasText: '默认' }).click();
  await page.getByTestId('tb-align-left').click();
  await page.keyboard.type(body);
  await expect(doc(run).locator('p')).toHaveText([head, body]);
  await expect(doc(run).locator('strong')).toHaveText([head]);
  expect(await aligns(run)).toEqual(['center', 'left']);
  await page.waitForTimeout(600); // 之后的操作和上面打的字分成两步撤销；也避开“连点”的判定
}

test('点一下刷子、拖过一段文字：格式过去了，刷子自动放下；撤销一次就回去', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await sample(r, '格式刷', '样板文字', '目标段落在这里');
  await expect(painter(r)).not.toHaveClass(/on/);
  await expect(painter(r)).toHaveAttribute('title', '格式刷（双击可连续刷，Esc 结束）');

  // 选中样板里的两个字（一段话的一部分：只带文字的格式），点刷子
  await dragOver(r, '板文');
  await painter(r).click();
  await expect(painter(r)).toHaveClass(/on/);
  await expect(painter(r)).toHaveAttribute('data-mode', 'once');
  await expect(painter(r)).toHaveAttribute('aria-pressed', 'true');
  await expect(doc(r)).toBeFocused();

  // 正文上的鼠标指针换成了刷子，而且那张图确实画得出来（没有被内容安全策略拦下）
  const cursor = await doc(r).evaluate((el) => getComputedStyle(el).cursor);
  expect(cursor).toMatch(/^url\("data:image\/svg\+xml,/);
  const drawn = await page.evaluate(async (value) => {
    const image = new Image();
    image.src = /url\("(.*?)"\)/.exec(value)![1]!;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, cursor);
  expect(drawn).toEqual([28, 24]);

  // 拖过目标里的两个字
  await dragOver(r, '段落');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '段落']);
  await expect(doc(r).locator('p').nth(1).locator('span[style*="font-size: 18pt"]')).toHaveText('段落');
  expect(await aligns(r)).toEqual(['center', 'left']); // 只带了文字的格式，对齐方式没动
  await expect(painter(r)).not.toHaveClass(/on/); // 刷一次就放下
  await expect(doc(r)).toHaveCSS('cursor', 'text');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  // 刷子已经放下：再拖别的文字不会刷
  await dragOver(r, '这里');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '段落']);

  // 撤销一次，正好回到刷之前；重做又刷上
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('strong')).toHaveText(['样板文字']);
  await expect(doc(r).locator('span[style*="font-size: 18pt"]')).toHaveText(['样板文字']);
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '段落']);

  // 存盘、关掉再打开：刷上去的格式在文件里
  await save(r);
  await sendCommand(r, 'closeFile');
  await r.queueOpen(r.file());
  await page.getByTestId('welcome-open').click();
  await page.getByTestId('pw-input').fill('correct-horse-battery');
  await page.getByTestId('pw-submit').click();
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '段落']);
  await expect(painter(r)).not.toHaveClass(/on/);
});

test('双击刷子可以连着刷好几处：拖过去、单击一个词、双击一个词都行；按 Esc 放下', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await sample(r, '连续刷', '样板文字', 'alpha beta gamma delta omega');

  // 光标停在样板那一段里（没有选区）：文字的格式和对齐方式都取
  await clickOn(r, '样板文字');
  await painter(r).dblclick();
  await expect(painter(r)).toHaveClass(/on/);
  await expect(painter(r)).toHaveAttribute('data-mode', 'sticky');

  // 拖过一个词（一段话的一部分）：只改文字
  await dragOver(r, 'alpha');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', 'alpha']);
  expect(await aligns(r)).toEqual(['center', 'left']);
  await expect(painter(r)).toHaveClass(/on/); // 还拿着

  // 在一个词上点一下：刷这个词；因为是“点在这一段里”，这一段的对齐方式也跟着样板
  await clickOn(r, 'gamma');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', 'alpha', 'gamma']);
  expect(await aligns(r)).toEqual(['center', 'center']);

  // 双击一个词：选中的就是刷到的
  await page.waitForTimeout(600);
  const omega = await spot(r, 'omega');
  await page.mouse.dblclick(omega.mid, omega.y);
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', 'alpha', 'gamma', 'omega']);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('omega');
  await expect(painter(r)).toHaveAttribute('data-mode', 'sticky');

  // 有别的东西要用 Esc 时（这里是字号菜单），Esc 先归它；刷子还拿着
  await page.getByTestId('tb-size').click();
  await expect(page.getByTestId('size-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('size-menu')).toHaveCount(0);
  await expect(painter(r)).toHaveClass(/on/);

  // 再按 Esc：放下刷子。之后拖过文字不再刷
  await page.keyboard.press('Escape');
  await expect(painter(r)).not.toHaveClass(/on/);
  await expect(painter(r)).not.toHaveAttribute('data-mode');
  await dragOver(r, 'beta');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', 'alpha', 'gamma', 'omega']);

  // 每刷一处是一步撤销：三处，撤销三次（第二次连对齐方式一起回去）
  await doc(r).click();
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', 'alpha', 'gamma']);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', 'alpha']);
  expect(await aligns(r)).toEqual(['center', 'left']);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('strong')).toHaveText(['样板文字']);

  // 拿着的时候再点一下按钮，也是放下
  await painter(r).dblclick();
  await expect(painter(r)).toHaveAttribute('data-mode', 'sticky');
  await page.waitForTimeout(600);
  await painter(r).click();
  await expect(painter(r)).not.toHaveClass(/on/);
});

test('空行也能刷：变成样板那样的对齐，接着打的字就是样板的格式', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await sample(r, '空行', '样板文字', '后面一段');
  await page.keyboard.press('Enter'); // 第三段：空行，左对齐，没有格式

  await clickOn(r, '样板文字');
  await painter(r).click();
  const empty = (await doc(r).locator('p').nth(2).boundingBox())!;
  await page.mouse.click(empty.x + 20, empty.y + empty.height / 2);
  await expect(painter(r)).not.toHaveClass(/on/);
  expect(await aligns(r)).toEqual(['center', 'left', 'center']);
  await expect(page.getByTestId('tb-bold')).toHaveClass(/on/); // 工具栏上已经是样板的格式
  await page.keyboard.type('新的一行');
  await expect(doc(r).locator('p').nth(2).locator('strong')).toHaveText('新的一行');
  await expect(doc(r).locator('p').nth(2).locator('span[style*="font-size: 18pt"]')).toHaveText('新的一行');
});

test('菜单“格式 › 复制格式 / 粘贴格式”：取一次可以粘贴很多次，和刷子用的是同一份；焦点在标题框时不动正文', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await sample(r, '菜单', '样板文字', '目标段落在这里');

  const items = await r.app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!
      .items.find((item) => item.label === '格式')!
      .submenu!.items.map((item) => [item.label, item.accelerator ?? null]),
  );
  expect(items).toContainEqual(['复制格式', 'CmdOrCtrl+Alt+C']);
  expect(items).toContainEqual(['粘贴格式', 'CmdOrCtrl+Alt+V']);

  // 这两个快捷键页面自己不处理、也不拦（焦点在正文里时也一样）：按键原样留给菜单
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { __keys: string[] }).__keys = []);
    window.addEventListener('keydown', (e) => {
      if (e.altKey && (e.metaKey || e.ctrlKey) && /^Key[CV]$/.test(e.code)) seen.push(`${e.code} ${e.defaultPrevented ? '被拦下' : '放行'}`);
    });
  });
  await doc(r).click();
  await page.keyboard.press(`${MOD}+Alt+c`);
  await page.keyboard.press(`${MOD}+Alt+v`);
  expect(await page.evaluate(() => (window as unknown as { __keys: string[] }).__keys)).toEqual(['KeyC 放行', 'KeyV 放行']);
  await expect(doc(r).locator('p')).toHaveText(['样板文字', '目标段落在这里']);

  // 还没取过格式就粘贴：正文不变，提示一句
  await dragOver(r, '目标');
  await clickMenu(r, '格式', '粘贴格式');
  await expect(page.locator('.toast')).toContainText('还没有可以粘贴的格式');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字']);

  await dragOver(r, '样板');
  await clickMenu(r, '格式', '复制格式');
  await dragOver(r, '目标');
  await clickMenu(r, '格式', '粘贴格式');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '目标']);
  await dragOver(r, '这里');
  await clickMenu(r, '格式', '粘贴格式');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '目标', '这里']);
  await expect(painter(r)).not.toHaveClass(/on/); // 用菜单不会把刷子拿起来

  // 焦点在标题框里：粘贴格式不动正文（正文里的选区还是“这里”之前选的那一处）
  await dragOver(r, '段落');
  await page.getByTestId('title-input').click();
  await clickMenu(r, '格式', '粘贴格式');
  await page.waitForTimeout(300);
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '目标', '这里']);

  // 用刷子取一份新的（没有格式的“在”），菜单里粘贴的就是这一份
  await dragOver(r, '在');
  await painter(r).click();
  await expect(painter(r)).toHaveClass(/on/);
  await page.keyboard.press('Escape');
  await expect(painter(r)).not.toHaveClass(/on/);
  await dragOver(r, '样板');
  await expect(doc(r).locator('strong')).toHaveText(['样板文字', '目标', '这里']); // 刷子已经放下：拖过去不刷
  await clickMenu(r, '格式', '粘贴格式');
  await expect(doc(r).locator('strong')).toHaveText(['文字', '目标', '这里']);
});

test('从一篇刷到另一篇；回收站里的文章刷不了，刷子在它上面也不算用掉', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '只读的那篇', '回收站里的字');
  await writeArticle(r, '另一篇', '另一篇里的字');
  await sample(r, '样板那篇', '样板文字', '后面一段');
  await save(r);

  // 把“只读的那篇”放进回收站
  await row(r, '只读的那篇').click();
  await expect(doc(r)).toHaveText('回收站里的字');
  await sendCommand(r, 'trashArticle');
  await expect(page.getByTestId('nav-trash')).toContainText('1');
  await save(r);

  // 在样板那篇里拿起刷子（一直拿着），到另一篇里去刷
  await row(r, '样板那篇').click();
  await expect(doc(r).locator('p').first()).toHaveText('样板文字');
  await dragOver(r, '样板');
  await painter(r).dblclick();
  await row(r, '另一篇').click();
  await expect(doc(r)).toHaveText('另一篇里的字');
  await expect(painter(r)).toHaveAttribute('data-mode', 'sticky');
  await dragOver(r, '另一篇');
  await expect(doc(r).locator('strong')).toHaveText(['另一篇']);
  await save(r);

  // 到回收站里看那篇只读的：刷子还亮着（点得动，好把它放下），但指针不是刷子，拖过文字也刷不上
  await page.getByTestId('nav-trash').click();
  await row(r, '只读的那篇').click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await expect(doc(r)).toHaveAttribute('contenteditable', 'false');
  await expect(painter(r)).toHaveClass(/on/);
  await expect(painter(r)).toBeEnabled();
  await expect(page.getByTestId('tb-bold')).toBeDisabled();
  await expect(doc(r)).toHaveCSS('cursor', 'default');
  await dragOver(r, '回收站');
  await sendCommand(r, 'pasteFormat');
  await page.waitForTimeout(400);
  await expect(doc(r).locator('strong')).toHaveCount(0);
  await expect(doc(r)).toHaveText('回收站里的字');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/); // 没有多出任何改动
  await expect(painter(r)).toHaveAttribute('data-mode', 'sticky'); // 没有用掉

  // 放下之后，在只读的文章里刷子按钮和别的格式按钮一样是灰的
  await painter(r).click();
  await expect(painter(r)).not.toHaveClass(/on/);
  await expect(painter(r)).toBeDisabled();
});

test('英文界面：刷子的提示和菜单项是英文', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  await writeArticle(r, 'Painter', 'Some text', 'Diary');
  await expect(painter(r)).toHaveAttribute('title', 'Format Painter (double-click to keep painting, Esc to stop)');
  const labels = await r.app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!
      .items.find((item) => item.label === 'Format')!
      .submenu!.items.map((item) => item.label),
  );
  expect(labels).toEqual(expect.arrayContaining(['Copy Formatting', 'Paste Formatting', 'Clear Formatting']));
});
