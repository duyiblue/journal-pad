import { expect, test } from '@playwright/test';
import { clickOn, createFile, doc, DOC_END, dragOver, launch, MOD, openFile, save, sendCommand, spot, writeArticle, type Running } from './helpers';

let r: Running;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(async () => {
  await r?.cleanup();
});

/** 选中正文里的全部内容。 */
async function selectAll(): Promise<void> {
  await doc(r).click();
  await r.page.keyboard.press(`${MOD}+a`);
}

test('加粗、斜体、下划线、删除线：快捷键与工具栏', async () => {
  const { page } = r;
  await writeArticle(r, '格式', '普通文字');
  await selectAll();

  await page.keyboard.press(`${MOD}+b`);
  await expect(doc(r).locator('strong')).toHaveText('普通文字');
  await expect(page.getByTestId('tb-bold')).toHaveClass(/on/);

  await page.keyboard.press(`${MOD}+i`);
  await expect(doc(r).locator('em')).toHaveText('普通文字');
  await page.getByTestId('tb-underline').click();
  await expect(doc(r).locator('u')).toHaveText('普通文字');
  await page.getByTestId('tb-strike').click();
  await expect(doc(r).locator('s')).toHaveText('普通文字');

  // 再点一次取消
  await page.getByTestId('tb-bold').click();
  await expect(doc(r).locator('strong')).toHaveCount(0);
  await expect(doc(r).locator('em')).toHaveText('普通文字');

  // 清除格式
  await page.getByTestId('tb-clear').click();
  await expect(doc(r).locator('em, u, s, strong')).toHaveCount(0);
  await expect(doc(r)).toHaveText('普通文字');
});

test('没有选区时设置格式，对接下来输入的文字生效', async () => {
  const { page } = r;
  await writeArticle(r, '格式', '前面');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('粗体');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('后面');
  await expect(doc(r).locator('strong')).toHaveText('粗体');
  await expect(doc(r)).toHaveText('前面粗体后面');

  // 在空行上先选好格式、再改对齐方式，然后才开始打字：之前选的格式不会丢（和 Word 一样）。
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('[data-size="18"]').first().click();
  await page.getByTestId('tb-align-center').click();
  await expect(page.getByTestId('tb-italic')).toHaveClass(/on/);
  await page.keyboard.type('居中的斜体');
  const centered = doc(r).locator('p[style*="text-align: center"]');
  await expect(centered.locator('em')).toHaveText('居中的斜体');
  await expect(centered.locator('span[style*="font-size: 18pt"]')).toHaveText('居中的斜体');

  // 光标处“清除格式”：接下来输入的文字不带格式，段落回到默认对齐状态。
  await page.getByTestId('tb-clear').click();
  await page.keyboard.type('清除之后');
  await expect(doc(r).locator('em')).toHaveText('居中的斜体');
  await expect(doc(r).locator('p[style*="text-align: center"]')).toHaveCount(0);
  await expect(doc(r).locator('p').nth(1)).toHaveText('居中的斜体清除之后');
  await expect(doc(r).locator('p').nth(1)).toHaveAttribute('style', /text-align: justify/);

  // 字号改回“默认”之后打的字：就是没有格式的字，外面不套一层什么都没设的 <span>。
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('[data-size="18"]').first().click();
  await page.keyboard.type('大字');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('.menu-item', { hasText: '默认' }).click();
  await page.keyboard.type('默认大小');
  await expect(doc(r).locator('p').nth(2).locator('span[style*="font-size: 18pt"]')).toHaveText('大字');
  await expect(doc(r).locator('p').nth(3)).toHaveText('默认大小');
  await expect(doc(r).locator('p').nth(3).locator('span')).toHaveCount(0);

  // 光标在加粗的字中间：先按斜体、再取消加粗，刚按的斜体不丢——接着打的字是斜体，不加粗。
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight'); // “前面粗|体后面”
  await expect(page.getByTestId('tb-bold')).toHaveClass(/on/);
  await page.keyboard.press(`${MOD}+i`);
  await page.keyboard.press(`${MOD}+b`);
  await expect(page.getByTestId('tb-italic')).toHaveClass(/on/);
  await expect(page.getByTestId('tb-bold')).not.toHaveClass(/on/);
  await page.keyboard.type('新');
  const first = doc(r).locator('p').first();
  await expect(first).toHaveText('前面粗新体后面');
  await expect(first.locator('em')).toHaveText('新');
  await expect(first.locator('strong')).toHaveText(['粗', '体']);
});

test('段落格式：新建文章两端对齐、单倍行距、无缩进、段前段后为 0；对齐按什么就是什么，复制带着它，粘贴改成带格式的也是', async () => {
  const { page } = r;
  await writeArticle(r, '段落格式', '第一段');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二段');

  const paras = doc(r).locator('p');
  const first = await paras.first().evaluate((p) => {
    const s = getComputedStyle(p);
    const next = p.nextElementSibling!;
    return {
      align: s.textAlign,
      indent: s.textIndent,
      margins: [s.marginTop, s.marginBottom],
      lineHeight: parseFloat(s.lineHeight) / parseFloat(s.fontSize),
      // 下一段紧挨着这一段，中间没有空白
      gap: next.getBoundingClientRect().top - p.getBoundingClientRect().bottom,
    };
  });
  expect(first).toMatchObject({ align: 'justify', indent: '0px', margins: ['0px', '0px'] });
  expect(first.lineHeight).toBeCloseTo(1.25, 3);
  expect(first.gap).toBeCloseTo(0, 1);

  // 每一段都明确写着对齐方式：新建文章是默认对齐状态（两端对齐），工具栏上亮的是它
  await expect(paras.first()).toHaveAttribute('style', /text-align: justify/);
  await expect(page.getByTestId('tb-align-justify')).toHaveClass(/on/);
  await page.getByTestId('tb-align-left').click();
  await expect(page.getByTestId('tb-align-left')).toHaveClass(/on/);
  await expect(page.getByTestId('tb-align-justify')).not.toHaveClass(/on/);
  await expect(paras.nth(1)).toHaveCSS('text-align', 'left');
  await expect(paras.first()).toHaveCSS('text-align', 'justify');

  // 保存、关掉再打开，还是左对齐
  await save(r);
  await sendCommand(r, 'closeFile');
  await openFile(r, r.file());
  await expect(paras.nth(1)).toHaveCSS('text-align', 'left');

  // 复制出去的内容带着每一段的对齐方式，两端对齐的也带着
  await doc(r).click();
  await page.keyboard.press(`${MOD}+a`);
  const html = await doc(r).evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData('text/html');
  });
  expect(html).toMatch(/<p[^>]*text-align: justify[^>]*>第一段</);
  expect(html).toMatch(/<p[^>]*text-align: left[^>]*>第二段</);

  // 粘到一个左对齐的空行上：都跟着这一行；改成带格式，各段是各自的对齐方式
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.waitForTimeout(300); // 等光标位置同步过去
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tb-align-left')).toHaveClass(/on/);
  await expect(paras).toHaveCount(3);
  await doc(r).evaluate((el, markup) => {
    const data = new DataTransfer();
    data.setData('text/html', markup);
    data.setData('text/plain', '第一段\n第二段');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
  await expect(paras).toHaveText(['第一段', '第二段', '第一段', '第二段']);
  const aligns = () => paras.evaluateAll((ps) => ps.map((p) => getComputedStyle(p).textAlign));
  expect(await aligns()).toEqual(['justify', 'left', 'left', 'left']);
  await page.getByTestId('paste-rich').click();
  expect(await aligns()).toEqual(['justify', 'left', 'justify', 'left']);

  // 按什么就是什么：再按一次两端对齐，还是两端对齐
  await paras.nth(1).click();
  await expect(page.getByTestId('tb-align-left')).toHaveClass(/on/);
  await page.getByTestId('tb-align-justify').click();
  await page.getByTestId('tb-align-justify').click();
  await expect(paras.nth(1)).toHaveAttribute('style', /text-align: justify/);
  await expect(page.getByTestId('tb-align-justify')).toHaveClass(/on/);
});

test('⇧↓、⇧↑ 选一行再点居中、清除格式：变的只有看着选中的那一段，旁边那一段不动；亮着的对齐按钮也是这一段的', async () => {
  const { page } = r;
  await writeArticle(r, '只对齐这一段', '第一段');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-align-right').click();
  await page.keyboard.type('第二段');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第三段');
  const aligns = () => doc(r).locator('p').evaluateAll((ps) => ps.map((p) => getComputedStyle(p).textAlign));
  expect(await aligns()).toEqual(['justify', 'right', 'right']);
  const lit = (name: string) => page.getByTestId(`tb-align-${name}`);

  // 光标在第一段开头，⇧↓：选区到了第二段的开头，看着选中的只有第一段
  const first = await spot(r, '第一段');
  await page.mouse.click(first.left, first.y);
  await page.keyboard.press('Shift+ArrowDown');
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe('第一段');
  await expect(lit('justify')).toHaveClass(/on/); // 亮的是第一段的，不是“两段不一样”
  await lit('center').click();
  expect(await aligns()).toEqual(['center', 'right', 'right']);
  await expect(lit('center')).toHaveClass(/on/);
  await page.getByTestId('tb-clear').click(); // 清除格式：也只有第一段回到默认
  expect(await aligns()).toEqual(['justify', 'right', 'right']);

  // 光标在第二段末尾，⇧↑：选区从第一段的末尾起，看着选中的只有第二段
  await page.waitForTimeout(600);
  const second = await spot(r, '第二段');
  await page.mouse.click(second.right, second.y);
  await page.keyboard.press('Shift+ArrowUp');
  expect(await page.evaluate(() => getSelection()?.toString().trim())).toBe('第二段');
  await expect(lit('right')).toHaveClass(/on/);
  await lit('center').click();
  expect(await aligns()).toEqual(['justify', 'center', 'right']);
  await page.keyboard.press(`${MOD}+z`);
  expect(await aligns()).toEqual(['justify', 'right', 'right']);
});

test('另起一段（回车、粘贴几行、拖进来）沿用上一段的对齐方式；新开一篇用默认对齐状态', async () => {
  const { page } = r;
  const paras = doc(r).locator('p');
  const aligns = () => paras.evaluateAll((ps) => ps.map((p) => getComputedStyle(p).textAlign));

  await writeArticle(r, '对齐', '第一段');
  await page.getByTestId('tb-align-center').click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二段');
  await expect(page.getByTestId('tb-align-center')).toHaveClass(/on/);
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-align-left').click();
  await page.keyboard.type('第三段');
  await page.keyboard.press('Enter');
  await page.keyboard.type('第四段');
  await expect(paras).toHaveText(['第一段', '第二段', '第三段', '第四段']);
  expect(await aligns()).toEqual(['center', 'center', 'left', 'left']);

  // 在左对齐那段中间粘贴几行：新出来的几段、原来那段的后半截都还是左对齐
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(700); // 等光标位置同步过去；粘贴也和前面打的字分成两步撤销
  await doc(r).evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', '一\n二\n三');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(paras).toHaveText(['第一段', '第二段', '第三段', '第四一', '二', '三段']);
  expect(await aligns()).toEqual(['center', 'center', 'left', 'left', 'left', 'left']);
  // 撤销一次就回到粘贴之前
  await page.keyboard.press(`${MOD}+z`);
  await expect(paras).toHaveText(['第一段', '第二段', '第三段', '第四段']);
  expect(await aligns()).toEqual(['center', 'center', 'left', 'left']);

  // 从别处拖进来两行，放在居中的第一段上（光标还在左对齐的第四段里）：跟着放下的那一段，也是居中
  const box = (await paras.first().boundingBox())!;
  await doc(r).evaluate(
    (el, at) => {
      const data = new DataTransfer();
      data.setData('text/plain', '甲\n乙');
      el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  await expect(paras).toHaveCount(5);
  await expect(paras.first()).toContainText('甲');
  await expect(paras.nth(1)).toContainText('乙');
  expect(await aligns()).toEqual(['center', 'center', 'center', 'left', 'left']);

  // 新开一篇：第一段是默认对齐状态（两端对齐），另起一段也跟着
  await writeArticle(r, '新的一篇', '默认');
  await expect(page.getByTestId('tb-align-justify')).toHaveClass(/on/);
  await page.keyboard.press('Enter');
  await page.keyboard.type('还是默认');
  await expect(paras).toHaveText(['默认', '还是默认']);
  expect(await aligns()).toEqual(['justify', 'justify']);
  await expect(doc(r).locator('p[style*="text-align: justify"]')).toHaveCount(2);
});

test('字体与字号', async () => {
  const { page } = r;
  await writeArticle(r, '字体字号', '需要调整的文字');
  await selectAll();

  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('[data-size="18"]').first().click();
  await expect(doc(r).locator('span[style*="font-size: 18pt"]')).toHaveText('需要调整的文字');
  await expect(page.getByTestId('tb-size')).toContainText('小二');

  // 自定义磅值
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-custom').fill('13.5');
  await page.getByTestId('size-custom').press('Enter');
  await expect(doc(r).locator('span[style*="font-size: 13.5pt"]')).toHaveText('需要调整的文字');

  // 字体
  await selectAll();
  await page.getByTestId('tb-font').click();
  const fontItem = page.getByTestId('font-menu').locator('.menu-item', { hasText: /^(宋体|Times New Roman|Arial)$/ }).first();
  const fontName = (await fontItem.textContent())!;
  await fontItem.click();
  await expect(doc(r).locator('span[style*="font-family"]')).toHaveText('需要调整的文字');
  await expect(page.getByTestId('tb-font')).toContainText(fontName);

  // 恢复默认字号：字体仍在
  await selectAll();
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('.menu-item', { hasText: '默认' }).click();
  await expect(doc(r).locator('span[style*="font-size"]')).toHaveCount(0);
  await expect(doc(r).locator('span[style*="font-family"]')).toHaveText('需要调整的文字');
});

/** 正文里的字实际是用哪些字体画出来的：[字体名, 是不是应用里带的字体文件]。 */
async function paintedWith(): Promise<[string, boolean][]> {
  const cdp = await r.page.context().newCDPSession(r.page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.page-body .jp-doc p' });
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
  await cdp.detach();
  return fonts.map((font) => [font.familyName, font.isCustomFont]);
}

test('自带字体：菜单里单独一组；选了哪一款，字就用应用里带的那款字体文件画出来', async () => {
  const { page } = r;
  await writeArticle(r, '自带字体', '永和九年 Journal 123');
  const pick = async (name: string): Promise<void> => {
    await selectAll();
    await page.getByTestId('tb-font').click();
    await page.getByTestId('font-menu').locator('.menu-item', { hasText: new RegExp(`^${name}$`) }).click();
    await expect(page.getByTestId('tb-font')).toContainText(name);
    await page.evaluate(() => document.fonts.ready);
  };

  // 菜单：“默认字体”下面先是自带的一组七项，再是本机的
  await page.getByTestId('tb-font').click();
  const menu = page.getByTestId('font-menu');
  await expect(menu.locator('.menu-group')).toHaveText(['自带字体', '本机字体']);
  expect((await menu.locator('.menu-scroll .menu-item').allTextContents()).slice(0, 8)).toEqual([
    '默认字体',
    '宋体',
    '黑体',
    '楷体',
    '仿宋',
    'Times New Roman',
    'Arial',
    'Source Code Pro',
  ]);
  await page.keyboard.press('Escape');

  // 中文四款：汉字、字母、数字全都出自应用里带的那一款
  const cjk: [string, RegExp][] = [
    ['宋体', /^Noto Serif SC/],
    ['黑体', /^Noto Sans SC/],
    ['楷体', /^LXGW WenKai/],
    ['仿宋', /^Zhuque Fangsong/],
  ];
  for (const [name, family] of cjk) {
    await pick(name);
    expect(await paintedWith(), name).toEqual([[expect.stringMatching(family), true]]);
  }
  await expect(doc(r).locator('p span')).toHaveAttribute('style', 'font-family: "Zhuque Fangsong", STFangsong, FangSong, serif;');

  // 西文三款里没有汉字：汉字落到自带的宋体 / 黑体上，不落到本机字体上
  await pick('Source Code Pro');
  expect((await paintedWith()).sort()).toEqual([
    [expect.stringMatching(/^Noto Sans SC/), true],
    [expect.stringMatching(/^Source Code Pro/), true],
  ]);
  // Times New Roman、Arial：字母用本机的那一款，本机没有才用自带的同宽字体
  const latin: [string, string, RegExp, RegExp][] = [
    ['Times New Roman', 'Times New Roman', /^Tinos/, /^Noto Serif SC/],
    ['Arial', 'Arial', /^Arimo/, /^Noto Sans SC/],
  ];
  for (const [name, local, standIn, hanzi] of latin) {
    await pick(name);
    const fonts = await paintedWith();
    expect(fonts, name).toHaveLength(2);
    expect(fonts).toContainEqual([expect.stringMatching(hanzi), true]);
    expect(fonts.some(([family, bundled]) => (bundled ? standIn.test(family) : family === local))).toBe(true);
  }

  // 楷体的粗体是另一份字体文件，不是把常规的描粗
  await pick('楷体');
  await page.getByTestId('tb-bold').click();
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight}`));
  expect(loaded.map((face) => face.replaceAll('"', ''))).toContain('LXGW WenKai 700');
});

test('正文的默认字体也能选自带的：没单独设过字体的文字跟着换', async () => {
  const { page } = r;
  await writeArticle(r, '默认字体', '永和九年');
  expect((await paintedWith()).every(([, bundled]) => !bundled)).toBe(true); // 出厂的默认字体是系统字体

  await page.getByTestId('tb-font').click();
  await page.getByTestId('font-menu').locator('.menu-item', { hasText: '设置正文默认字体与字号' }).click();
  const select = page.getByTestId('default-font');
  await expect(select.locator('optgroup')).toHaveCount(2);
  expect(await select.locator('optgroup').evaluateAll((groups) => groups.map((g) => (g as HTMLOptGroupElement).label))).toEqual(['自带字体', '本机字体']);
  await select.selectOption({ label: '楷体' });
  await page.getByTestId('dlg-defaults').getByRole('button', { name: '完成' }).click();
  await page.evaluate(() => document.fonts.ready);

  expect(await paintedWith()).toEqual([[expect.stringMatching(/^LXGW WenKai/), true]]);
  await expect(doc(r).locator('span[style*="font-family"]')).toHaveCount(0); // 文章内容没动
  await expect(page.getByTestId('tb-font')).toContainText('楷体');
});

test('项目符号列表与编号列表', async () => {
  const { page } = r;
  await writeArticle(r, '列表', '第一项');
  await page.getByTestId('tb-bullet').click();
  await expect(doc(r).locator('ul > li')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await page.keyboard.type('第二项');
  await page.keyboard.press('Enter');
  await page.keyboard.type('子项');
  await page.keyboard.press('Tab');
  await expect(doc(r).locator('ul > li')).toHaveCount(3);
  await expect(doc(r).locator('ul ul > li')).toHaveText('子项');
  await page.keyboard.press('Shift+Tab');
  await expect(doc(r).locator('ul ul')).toHaveCount(0);

  // 转成编号列表
  await page.getByTestId('tb-ordered').click();
  await expect(doc(r).locator('ol > li')).toHaveCount(3);
  await expect(doc(r).locator('ul')).toHaveCount(0);
  await expect(page.getByTestId('tb-ordered')).toHaveClass(/on/);

  // 连按两次回车退出列表
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('列表之后的段落');
  await expect(doc(r).locator('ol > li')).toHaveCount(3);
  await expect(doc(r).locator(':scope > p').last()).toHaveText('列表之后的段落');

  // 行首输入 “1. ” 自动开始编号列表；“- ” 自动开始项目符号列表
  await page.keyboard.press('Enter');
  await page.keyboard.type('- 自动列表');
  await expect(doc(r).locator('ul > li')).toHaveText('自动列表');
  // 但 *星号* 不会被自动变成斜体
  await page.keyboard.type(' 5*3*2');
  await expect(doc(r).locator('em')).toHaveCount(0);
});

test('多级列表里选中一项连同它的下级，按回车：原处空出一项，接着打的字就在里面；⇧↓ 选中中间一行按回车，编号列表不会断成两个；撤销一步就回去', async () => {
  const { page } = r;
  const { keyboard } = page;
  await writeArticle(r, '多级列表', '- 一级');
  await keyboard.press('Enter');
  await keyboard.type('甲级');
  await keyboard.press('Tab');
  await keyboard.press('Enter');
  await keyboard.type('二级');
  await keyboard.press('Enter');
  await keyboard.type('三级');
  await keyboard.press('Tab');
  const lines = doc(r).locator('p');
  await expect(lines).toHaveText(['一级', '甲级', '二级', '三级']);
  for (let i = 0; i < 5; i++) await keyboard.press('Shift+ArrowLeft'); // 从“三级”末尾往回，选到“二级”开头
  await expect(page.getByTestId('word-count')).toHaveText('已选 4 / 8 字');
  await page.waitForTimeout(700); // 回车另算一步，不和前面打的字并在一起
  await keyboard.press('Enter');
  await expect(lines).toHaveText(['一级', '甲级', '']);
  await page.waitForTimeout(700);
  await keyboard.type('另写的');
  await expect(doc(r).locator('ul > li > ul > li')).toHaveText(['甲级', '另写的']);
  await keyboard.press(`${MOD}+z`);
  await keyboard.press(`${MOD}+z`);
  await expect(lines).toHaveText(['一级', '甲级', '二级', '三级']);

  await writeArticle(r, '编号列表', '1. 甲');
  await keyboard.press('Enter');
  await keyboard.type('乙');
  await keyboard.press('Enter');
  await keyboard.type('丙');
  await keyboard.press('ArrowUp');
  await keyboard.press('ArrowLeft');
  await keyboard.press('Shift+ArrowDown');
  await expect(page.getByTestId('word-count')).toHaveText('已选 1 / 3 字');
  await page.waitForTimeout(700);
  await keyboard.press('Enter');
  await expect(doc(r).locator('ol > li')).toHaveText(['甲', '', '丙']);
  await expect(doc(r).locator('ol')).toHaveCount(1);
  await keyboard.press(`${MOD}+z`);
  await expect(lines).toHaveText(['甲', '乙', '丙']);
});

test('列表里从一项的中间选到下一项的中间，按回车：后半截还是单独的一项，有自己的圆点；全选、从尾选到头，再按回车，剩一个空行；撤销一步就回去', async () => {
  const { page } = r;
  const { keyboard } = page;
  await writeArticle(r, '跨着两项', '- 苹果香蕉');
  await keyboard.press('Enter');
  await keyboard.type('橘子西瓜');
  const lines = doc(r).locator('p');
  for (let i = 0; i < 2; i++) await keyboard.press('ArrowLeft');
  for (let i = 0; i < 5; i++) await keyboard.press('Shift+ArrowLeft'); // 从“橘子”后面往回，选到“香蕉”前面
  await expect(page.getByTestId('word-count')).toHaveText('已选 4 / 8 字');
  await page.waitForTimeout(700); // 回车另算一步，不和前面打的字并在一起
  await keyboard.press('Enter');
  await expect(doc(r).locator('ul > li')).toHaveText(['苹果', '西瓜']);
  await page.waitForTimeout(700);
  await keyboard.type('大');
  await expect(doc(r).locator('ul > li')).toHaveText(['苹果', '大西瓜']);
  await keyboard.press(`${MOD}+z`);
  await keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('ul > li')).toHaveText(['苹果香蕉', '橘子西瓜']);

  // 从尾选到头（拖过全文也是），选中的是全部的字；全选，选中的是整个文档。编辑器看到的不一样
  const endToStart = () => keyboard.press(DOC_END).then(() => keyboard.press(MOD === 'Meta' ? 'Meta+Shift+ArrowUp' : 'Control+Shift+Home'));
  for (const pickAll of [() => keyboard.press(`${MOD}+a`), endToStart]) {
    await pickAll();
    await expect(page.getByTestId('word-count')).toHaveText('已选 8 / 8 字');
    await keyboard.press('Enter');
    await expect(lines).toHaveText(['']);
    await expect(doc(r).locator('ul')).toHaveCount(0);
    await page.waitForTimeout(700);
    await keyboard.type('重新写');
    await expect(lines).toHaveText(['重新写']);
    await keyboard.press(`${MOD}+z`);
    await keyboard.press(`${MOD}+z`);
    await expect(doc(r).locator('ul > li')).toHaveText(['苹果香蕉', '橘子西瓜']);
  }
});

test('两个空段落，从第二个往上选到第一个（⇧↑）：点居中，居中的是选中的上面那个；点项目符号就成列表，页面不会卡死；选中列表里的字再撤销，列表还在；全选删除才不留下空列表', async () => {
  const { page } = r;
  await writeArticle(r, '空着的两段', '');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+ArrowUp');
  const items = doc(r).locator('ul > li');
  const centered = doc(r).locator('p[style*="text-align: center"]');
  // 选区停在第二个空行的开头：它没有被选中（和有字的行一样），对齐按钮不动它
  await page.getByTestId('tb-align-center').click();
  await expect(centered).toHaveCount(1);
  await expect(doc(r).locator('p').first()).toHaveCSS('text-align', 'center');
  await page.getByTestId('tb-bullet').click();
  await expect(items).toHaveCount(2);
  await expect(centered).toHaveCount(1);

  // 两项还选着：打的字顶替它们。再把打的字选中，撤销一步，只撤销打字
  await page.waitForTimeout(700); // 打字另算一步
  await page.keyboard.type('甲');
  await expect(items).toHaveText(['甲']);
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByTestId('word-count')).toHaveText('已选 1 / 1 字');
  await page.keyboard.press(`${MOD}+z`);
  await expect(items).toHaveText(['', '']);
  await expect(centered).toHaveCount(1);

  // 撤销之后又是两项都选着：这回删除，剩下一个普通的空段落
  await page.keyboard.press('Backspace');
  await expect(doc(r).locator('ul')).toHaveCount(0);
  await expect(doc(r).locator('p')).toHaveCount(1);
  await expect(centered).toHaveCount(0);

  // 一路撤销到底
  for (let i = 0; i < 4; i++) await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('p')).toHaveCount(1);
  await expect(page.getByTestId('tb-undo')).toBeDisabled();
});

test('按在选中的字上马上拖：从按下的地方重新选到松开的地方；停一下再拖，才是把选中的字搬走；⇧ 还是延伸原来的选区', async () => {
  const { page } = r;
  const { mouse } = page;
  await writeArticle(r, '重新选', '甲乙丙丁戊己庚辛');
  await page.keyboard.press('Enter');
  await page.keyboard.type('子丑寅卯');
  const lines = doc(r).locator('p');
  const selected = (): Promise<string> => page.evaluate(() => getSelection()!.toString().replace(/\n+/g, '/'));
  /** 选中“丙丁戊己”，从“丁”和“戊”中间按下，停 hold 毫秒，分 steps 步拖到 to 的正中间，松开。 */
  const drag = async (to: string, steps: number, hold = 0): Promise<void> => {
    await clickOn(r, '寅卯'); // 先点到别处，不然又是按在选中的字上
    await dragOver(r, '丙丁戊己');
    await expect.poll(selected).toBe('丙丁戊己');
    const from = await spot(r, '丁戊');
    const end = await spot(r, to);
    await mouse.move(from.mid, from.y);
    await mouse.down();
    if (hold) await page.waitForTimeout(hold);
    await mouse.move(end.mid, end.y, { steps });
    await mouse.up();
  };

  // 往后、往前、拖到下一段；一步就到的（甩得很快）也一样
  await drag('庚辛', 10);
  await expect.poll(selected).toBe('戊己庚');
  await drag('庚辛', 1);
  await expect.poll(selected).toBe('戊己庚');
  await drag('子丑', 10);
  await expect.poll(selected).toBe('戊己庚辛/子');
  await drag('甲乙', 10);
  await expect.poll(selected).toBe('乙丙丁');

  // 起点是按下的地方：按住 ⇧ 点，从那里算起。⇧ 按在选中的字上再拖也是，拖回起点就什么都没选
  const [start, inside, back, end] = [await spot(r, '丁戊'), await spot(r, '戊己'), await spot(r, '甲乙'), await spot(r, '庚辛')];
  await page.keyboard.down('Shift');
  await mouse.click(end.mid, end.y);
  await expect.poll(selected).toBe('戊己庚');
  await expect(page.getByTestId('word-count')).toHaveText('已选 3 / 12 字');
  await mouse.move(inside.mid, inside.y);
  await mouse.down();
  await mouse.move(back.mid, back.y, { steps: 10 });
  await expect.poll(selected).toBe('乙丙丁');
  await mouse.move(start.mid, start.y, { steps: 10 });
  await mouse.up();
  await page.keyboard.up('Shift');
  await expect.poll(selected).toBe('');

  // 停一下再拖，选中的字搬过去。停过之后猛地一甩，没搬成的，也只是重新选，不会把刚选上的字搬走
  await drag('庚辛', 3, 300);
  await expect.poll(selected).toBe('戊己庚');
  await expect(lines).toHaveText(['甲乙丙丁戊己庚辛', '子丑寅卯']);
  await drag('庚辛', 20, 300);
  await expect(lines).toHaveText(['甲乙庚丙丁戊己辛', '子丑寅卯']);
  await expect.poll(selected).toBe('丙丁戊己');

  // 两段都选中了，拖起来又放回到选中的字里面：就是没有拖。两段还是两段，也不多占撤销的一步
  await page.waitForTimeout(600);
  await page.keyboard.press(`${MOD}+a`);
  const [up, down] = [await spot(r, '丙丁'), await spot(r, '寅卯')];
  await mouse.move(up.mid, up.y);
  await mouse.down();
  await page.waitForTimeout(300);
  await mouse.move(down.mid, down.y, { steps: 20 });
  await mouse.up();
  await page.waitForTimeout(200);
  await expect(lines).toHaveText(['甲乙庚丙丁戊己辛', '子丑寅卯']);
  await sendCommand(r, 'undo');
  await expect(lines).toHaveText(['甲乙丙丁戊己庚辛', '子丑寅卯']);
});

test('把正文里选中的字拖进标题框、搜索框：放进去的是一份拷贝，正文里一个字不少', async () => {
  const { page } = r;
  await writeArticle(r, '周末', '今天去了海边散步');
  for (const [field, want] of [['search-input', '海边'], ['title-input', '海边周末']] as const) {
    await clickOn(r, '散步');
    await dragOver(r, '海边');
    await page.waitForTimeout(600); // 不然接着按的这一下算双击
    const from = await spot(r, '海边');
    const to = (await page.getByTestId(field).boundingBox())!;
    await page.mouse.move(from.mid, from.y);
    await page.mouse.down();
    await page.waitForTimeout(300);
    await page.mouse.move(from.mid + 8, from.y + 4, { steps: 2 });
    await page.mouse.move(to.x + 12, to.y + to.height / 2, { steps: 20 });
    await page.mouse.up();
    await expect(page.getByTestId(field)).toHaveValue(want);
    await expect(doc(r)).toHaveText('今天去了海边散步');
  }
});

test('撤销与重做：文字、格式、列表都可以回退', async () => {
  const { page } = r;
  await writeArticle(r, '撤销', '第一句。');
  await page.waitForTimeout(700); // 让下一次输入成为独立的一步
  await page.keyboard.type('第二句。');
  await expect(doc(r)).toHaveText('第一句。第二句。');

  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('第一句。');
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(doc(r)).toHaveText('第一句。第二句。');

  // 格式修改
  await selectAll();
  await page.keyboard.press(`${MOD}+b`);
  await expect(doc(r).locator('strong')).toHaveCount(1);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('strong')).toHaveCount(0);
  await page.keyboard.press(`${MOD}+y`);
  await expect(doc(r).locator('strong')).toHaveCount(1);

  // 字号（重做之后光标落在改动处，需要重新选中）
  await selectAll();
  await page.getByTestId('tb-size').click();
  await page.getByTestId('size-menu').locator('[data-size="24"]').first().click();
  await expect(doc(r).locator('span[style*="font-size: 24pt"]')).toHaveCount(1);
  await page.getByTestId('tb-undo').click();
  await expect(doc(r).locator('span[style*="font-size"]')).toHaveCount(0);
  await page.getByTestId('tb-redo').click();
  await expect(doc(r).locator('span[style*="font-size: 24pt"]')).toHaveCount(1);

  // 列表
  await page.getByTestId('tb-bullet').click();
  await expect(doc(r).locator('ul')).toHaveCount(1);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('ul')).toHaveCount(0);

  // Ctrl+Z / Ctrl+Y 在 macOS 上同样可用
  await page.keyboard.press('Control+z');
  await expect(doc(r).locator('span[style*="font-size"]')).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(doc(r).locator('span[style*="font-size: 24pt"]')).toHaveCount(1);

  // 一直撤销到最开始
  for (let i = 0; i < 12; i++) await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('');
  await expect(page.getByTestId('tb-undo')).toBeDisabled();
});

test('保存之后仍然可以撤销；撤销回已保存的内容后不再算有改动', async () => {
  const { page } = r;
  await writeArticle(r, '保存与撤销', '保存前的内容。');
  await save(r);
  await page.waitForTimeout(700);
  await page.keyboard.type('保存后又写的。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('保存前的内容。');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  // 继续撤销到保存点之前
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(doc(r)).toHaveText('保存前的内容。');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
});

test('每篇文章各自保留撤销历史，来回切换互不影响', async () => {
  const { page } = r;
  await writeArticle(r, '甲', '甲的内容');
  await writeArticle(r, '乙', '乙的内容');
  await page.waitForTimeout(700);
  await page.keyboard.type('，乙追加');

  const rows = page.getByTestId('article-row');
  await rows.filter({ hasText: '甲' }).click();
  await expect(doc(r)).toHaveText('甲的内容');
  await doc(r).click();
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('');

  await rows.filter({ hasText: '乙' }).click();
  await expect(doc(r)).toHaveText('乙的内容，乙追加');
  await doc(r).click();
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('乙的内容');

  await rows.filter({ hasText: '甲' }).click();
  await expect(doc(r)).toHaveText('');
  await doc(r).click();
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(doc(r)).toHaveText('甲的内容');
});

test('字数统计：全文与选区', async () => {
  const { page } = r;
  await writeArticle(r, '字数', '你好，world。');
  await expect(page.getByTestId('word-count')).toHaveText('5 字');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second line here');
  await expect(page.getByTestId('word-count')).toHaveText('8 字');
  for (let i = 0; i < 'Second line here'.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  await expect(page.getByTestId('word-count')).toHaveText('已选 3 / 8 字');
  // 列表里的字数也同步更新
  await expect(page.getByTestId('article-row').first()).toContainText('你好，world。');
});

test('标题：回车跳到正文；标题里的撤销是输入框自己的撤销', async () => {
  const { page } = r;
  await writeArticle(r, '最初的标题', '正文');
  const title = page.getByTestId('title-input');
  await title.click();
  await title.press(`${MOD}+a`);
  await page.keyboard.type('改过的标题');
  await expect(page.getByTestId('article-row').first()).toContainText('改过的标题');
  await page.keyboard.press(`${MOD}+z`);
  await expect(title).not.toHaveValue('改过的标题');
  // 正文没有受影响
  await expect(doc(r)).toHaveText('正文');
});

test('列表里选中了字按 Tab：缩进不了的（选区从最后一项伸到了下一段、选中第一项的字）什么都不做，选中的字不会被一个制表符顶替；缩进得了的照常缩进', async () => {
  const { page } = r;
  const { keyboard } = page;
  await writeArticle(r, '列表里的 Tab', '前一段');
  await keyboard.press('Enter');
  await keyboard.type('- 苹果');
  await keyboard.press('Enter');
  await keyboard.type('香蕉');
  await keyboard.press('Enter');
  await keyboard.type('橘子');
  await keyboard.press('Enter');
  await keyboard.press('Enter');
  await keyboard.type('后一段');
  const lines = doc(r).locator('p');
  const all = ['前一段', '苹果', '香蕉', '橘子', '后一段'];
  const count = page.getByTestId('word-count');
  await expect(lines).toHaveText(all);
  await expect(doc(r).locator('ul > li')).toHaveCount(3);
  const unchanged = async (selected: string): Promise<void> => {
    await expect(lines).toHaveText(all);
    await expect(doc(r).locator('ul > li')).toHaveCount(3);
    await expect(doc(r).locator('ul ul')).toHaveCount(0);
    await expect(doc(r)).toBeFocused();
    await expect(count).toHaveText(selected); // 还选着
  };

  // 从“后一段”的开头 ⇧↑：选中的是最后一项，选区的另一头还留在“后一段”的开头，伸出了列表
  const after = await spot(r, '后一段');
  await page.mouse.click(after.left - 1, after.y);
  await keyboard.press('Shift+ArrowUp');
  await expect(count).toHaveText('已选 2 / 12 字');
  await keyboard.press('Tab');
  await unchanged('已选 2 / 12 字');

  // 从最后一项的开头 ⇧↓：列表缩进着，光标落在“后一段”的字中间，两边都选中了字
  const last = await spot(r, '橘子');
  await page.mouse.click(last.left - 1, last.y);
  await keyboard.press('Shift+ArrowDown');
  await expect(count).toHaveText(/^已选 [345] \/ 12 字$/);
  const both = (await count.textContent())!;
  await keyboard.press('Tab');
  await unchanged(both);

  // 选中第一项的字：它前面没有可以让它当下级的一项，缩进不了
  await dragOver(r, '苹果');
  await expect(count).toHaveText('已选 2 / 12 字');
  await keyboard.press('Tab');
  await unchanged('已选 2 / 12 字');

  // 选中第二项的字：照常缩进
  await dragOver(r, '香蕉');
  await keyboard.press('Tab');
  await expect(doc(r).locator('ul ul > li')).toHaveText('香蕉');
  await expect(lines).toHaveText(all);
});

test('一项的末尾按 ⌃K，和按删除键一样：它的下级还在，一个字不少', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '清单', '- 甲');
  const { keyboard } = r.page;
  for (const text of ['乙', '丙']) {
    await keyboard.press('Enter');
    await keyboard.press('Tab');
    await keyboard.type(text);
  }
  await expect(doc(r).locator('li li li')).toHaveText('丙');
  await clickOn(r, '甲');
  await keyboard.press('Meta+ArrowRight');
  await keyboard.press('Control+k');
  await expect(doc(r).locator('li li li')).toHaveCount(0); // 往外升了一级
  await expect(doc(r).locator('li p')).toHaveText(['甲', '乙', '丙']);
});

test('Tab 在列表外插入制表符而不是跳走焦点；中文输入法组合输入', async () => {
  const { page } = r;
  await writeArticle(r, '输入', '');
  await page.keyboard.press('Tab');
  await page.keyboard.type('缩进的段落');
  await expect(doc(r)).toBeFocused();
  expect(await doc(r).evaluate((el) => el.textContent)).toBe('\t缩进的段落');

  // 用 CDP 模拟输入法：先出现拼音（组合态），再上屏汉字
  const cdp = await page.context().newCDPSession(page);
  await page.keyboard.press('Enter');
  await cdp.send('Input.imeSetComposition', { text: 'n', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await cdp.send('Input.imeSetComposition', { text: 'ni hao', selectionStart: 6, selectionEnd: 6 });
  await cdp.send('Input.insertText', { text: '你好' });
  await cdp.send('Input.imeSetComposition', { text: 'shi jie', selectionStart: 7, selectionEnd: 7 });
  await cdp.send('Input.insertText', { text: '世界' });
  await expect(doc(r).locator('p').last()).toHaveText('你好世界');
  // 组合输入的结果可以正常撤销
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r).locator('p').last()).not.toHaveText('你好世界');
});
