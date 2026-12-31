/**
 * 格式刷：在真实的应用里用鼠标操作——点刷子、拖过文字、单击一个词、双击连续刷、按 Esc 放下，
 * 以及菜单里的“复制格式 / 粘贴格式”。规则本身（取什么、刷到哪儿）的各种情形见 tests/renderer/painter.test.ts。
 */

import { expect, test } from '@playwright/test';
import { clickMenu, clickOn, createFile, doc, dragOver, launch, MOD, save, sendCommand, spot, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const painter = (run: Running) => run.page.getByTestId('tb-painter');
const row = (run: Running, title: string) => run.page.getByTestId('article-row').filter({ hasText: title });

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

test('刷一整段：拖到下一行的开头、从上一行的末尾拖起、三击，变的都只有这一段；双击只刷点到的那个词，字挪了地方也不会刷到别的', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await sample(r, '整段', '样板文字', '第一段');
  for (const line of ['第二段', '第三段 beta gamma delta', '第四段', '第五段']) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
  const strong = doc(r).locator('strong');
  await clickOn(r, '样板文字');
  await painter(r).dblclick(); // 连对齐方式一起取，一直拿着
  await page.waitForTimeout(600);

  // 从第二段的开头拖到第三段的开头：看着选中的只有第二段
  let from = await spot(r, '第二段');
  let to = await spot(r, '第三段');
  await page.mouse.move(from.left, from.y);
  await page.mouse.down();
  await page.mouse.move(from.mid, from.y, { steps: 4 });
  await page.mouse.move(to.left - 1, to.y, { steps: 4 });
  await page.mouse.up();
  await expect(strong).toHaveText(['样板文字', '第二段']);
  expect(await aligns(r)).toEqual(['center', 'left', 'center', 'left', 'left', 'left']);

  // 从第四段的末尾拖到第五段的末尾：看着选中的只有第五段
  from = await spot(r, '第四段');
  to = await spot(r, '第五段');
  await page.mouse.move(from.right + 30, from.y);
  await page.mouse.down();
  await page.mouse.move(to.mid, to.y, { steps: 4 });
  await page.mouse.move(to.right + 2, to.y, { steps: 4 });
  await page.mouse.up();
  await expect(strong).toHaveText(['样板文字', '第二段', '第五段']);
  expect(await aligns(r)).toEqual(['center', 'left', 'center', 'left', 'left', 'center']);

  // 双击一个词。第一下让这一段居中了，字都挪了地方；第二下刷的还是点到的那个词，对齐也不变，和拖过这个词一样
  const gamma = await spot(r, 'gamma');
  await page.mouse.dblclick(gamma.mid, gamma.y, { delay: 60 });
  await expect(strong).toHaveText(['样板文字', '第二段', 'gamma', '第五段']);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('gamma');
  expect(await aligns(r)).toEqual(['center', 'left', 'center', 'left', 'left', 'center']);

  // 三击：整段都刷上，是一步撤销
  await page.waitForTimeout(600);
  const beta = await spot(r, 'beta');
  await page.mouse.click(beta.mid, beta.y, { clickCount: 3, delay: 60 });
  await expect(strong).toHaveText(['样板文字', '第二段', '第三段 beta gamma delta', '第五段']);
  expect(await aligns(r)).toEqual(['center', 'left', 'center', 'center', 'left', 'center']);
  await page.keyboard.press(`${MOD}+z`);
  await expect(strong).toHaveText(['样板文字', '第二段', 'gamma', '第五段']);
  expect(await aligns(r)).toEqual(['center', 'left', 'center', 'left', 'left', 'center']);
});

test('点一下拿起的刷子也是连着点几下算一笔：双击只刷点到的那个词、对齐不变，三击刷一整段，各是一步撤销；系统没把两下算成双击时也一样；什么都没改的时候“重做”不会亮', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await sample(r, '单击的刷子', '样板文字', '第一段 beta gamma delta');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二段');
  const strong = doc(r).locator('strong');
  const before = ['center', 'left', 'left'];
  /** 光标放进样板那一段（连对齐方式一起取），点一下刷子：刷一次就放下的那种。 */
  const take = async (): Promise<void> => {
    await page.waitForTimeout(600);
    await clickOn(r, '样板文字');
    await painter(r).click();
    await expect(painter(r)).toHaveAttribute('data-mode', 'once');
    await page.waitForTimeout(600);
  };

  // 双击一个词：第一下让这一段居中了、刷子也放下了，第二下还算这一笔——刷的只是选中的那个词，对齐回到原样
  await take();
  const gamma = await spot(r, 'gamma');
  await page.mouse.dblclick(gamma.mid, gamma.y, { delay: 60 });
  await expect(strong).toHaveText(['样板文字', 'gamma']);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('gamma');
  expect(await aligns(r)).toEqual(before);
  await expect(painter(r)).not.toHaveClass(/on/);
  await page.keyboard.press(`${MOD}+z`);
  await expect(strong).toHaveText(['样板文字']);
  expect(await aligns(r)).toEqual(before);

  // 两下隔了 300 毫秒，系统没把它算成双击（系统的双击速度调快了就会这样）；编辑器照样当双击，这里也一样
  await take();
  await page.mouse.click(gamma.mid, gamma.y);
  await page.waitForTimeout(300);
  await page.mouse.click(gamma.mid, gamma.y, { clickCount: 1 });
  await expect(strong).toHaveText(['样板文字', 'gamma']);
  expect(await page.evaluate(() => getSelection()?.toString())).toBe('gamma');
  expect(await aligns(r)).toEqual(before);
  await page.keyboard.press(`${MOD}+z`);
  await expect(strong).toHaveText(['样板文字']);

  // 三击：整段都刷上，对齐也带上，一步撤销
  await take();
  const beta = await spot(r, 'beta');
  await page.mouse.click(beta.mid, beta.y, { clickCount: 3, delay: 60 });
  await expect(strong).toHaveText(['样板文字', '第一段 beta gamma delta']);
  expect(await aligns(r)).toEqual(['center', 'center', 'left']);
  await expect(painter(r)).not.toHaveClass(/on/);
  await page.keyboard.press(`${MOD}+z`);
  await expect(strong).toHaveText(['样板文字']);
  expect(await aligns(r)).toEqual(before);

  // 先把 gamma 刷成样板的文字格式（只选样板里两个字取的：不带对齐）。这是新的一步，“重做”灭了
  await page.waitForTimeout(600);
  await dragOver(r, '板文');
  await painter(r).click();
  await page.waitForTimeout(600);
  await dragOver(r, 'gamma');
  await expect(strong).toHaveText(['样板文字', 'gamma']);
  await expect(page.getByTestId('tb-redo')).toBeDisabled();
  // 再带着对齐去双击它：这个词本来就是样板的样子，双击又不带对齐——什么都不该变，“重做”也不该亮
  for (const pick of ['click', 'dblclick'] as const) {
    await page.waitForTimeout(600);
    await clickOn(r, '样板文字');
    await painter(r)[pick](); // 刷一次就放下的、一直拿着的，都一样
    await page.waitForTimeout(600);
    await page.mouse.dblclick(gamma.mid, gamma.y, { delay: 60 });
    await page.waitForTimeout(200);
    await expect(strong).toHaveText(['样板文字', 'gamma']);
    expect(await aligns(r)).toEqual(before);
    await expect(page.getByTestId('tb-redo')).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('save-state')).toHaveClass(/dirty/); // 之前的改动还在；没有多出别的
  }
  // 撤销一步，回去的正是刷 gamma 的那一步
  await page.keyboard.press(`${MOD}+z`);
  await expect(strong).toHaveText(['样板文字']);

  // 拖着刷的是完整的一笔：紧接着在起点再按一下（编辑器把它当成双击），刚刷的不会被收回去
  await page.waitForTimeout(600);
  await dragOver(r, '板文');
  await painter(r).dblclick(); // 只带文字格式，一直拿着
  await page.waitForTimeout(600);
  const delta = await spot(r, 'delta');
  await page.mouse.move(beta.left, beta.y);
  await page.mouse.down();
  await page.mouse.move(delta.right, delta.y, { steps: 3 });
  await page.mouse.up();
  await page.mouse.click(beta.left + 2, beta.y);
  await expect(strong).toHaveText(['样板文字', 'beta gamma delta']);
  await page.keyboard.press('Escape');
});

test('选中段首的几个字当样板，再从那里拖过整段：刷的是拖过的字，不会把样板拖走；按着 ⌃ 点是右键，不算刷', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '段首', '');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('样板');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('后面都是普通的字');
  const strong = doc(r).locator('strong');
  await expect(strong).toHaveText(['样板']);

  for (const hold of [0, 400]) {
    // 按住停一下再拖，浏览器会当成要把选中的字拖走
    await page.waitForTimeout(600);
    await dragOver(r, '样板');
    await page.waitForTimeout(600);
    await painter(r).click();
    if (process.platform === 'darwin') {
      const word = await spot(r, '普通');
      await page.keyboard.down('Control');
      await page.mouse.click(word.mid, word.y);
      await page.keyboard.up('Control');
      await expect.poll(async () => (await r.menus()).length).toBe(hold ? 2 : 1); // 弹出了右键菜单
      await expect(painter(r)).toHaveClass(/on/); // 没有刷，刷子还拿着
      await expect(strong).toHaveText(['样板']);
      await dragOver(r, '样板'); // 光标挪走了，再选中一次。它自己就是样板，刷了也没有变化
      await page.waitForTimeout(600);
      await painter(r).click();
    }
    const head = await spot(r, '样板');
    const end = await spot(r, '普通的字');
    await page.mouse.move(head.left, head.y);
    await page.mouse.down();
    await page.waitForTimeout(hold);
    await page.mouse.move(head.right, head.y, { steps: 6 });
    await page.mouse.move(end.right + 2, end.y, { steps: 6 });
    await page.mouse.up();
    await expect(strong).toHaveText(['样板后面都是普通的字']);
    await expect(doc(r)).toHaveText('样板后面都是普通的字');
    await expect(painter(r)).not.toHaveClass(/on/);
    await page.keyboard.press(`${MOD}+z`);
    await expect(strong).toHaveText(['样板']);
  }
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
