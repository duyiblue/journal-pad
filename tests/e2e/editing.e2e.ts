import { expect, test } from '@playwright/test';
import { createFile, doc, launch, MOD, openFile, save, sendCommand, writeArticle, type Running } from './helpers';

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

  // 光标处“清除格式”：接下来输入的文字不带格式，段落也回到默认对齐。
  await page.getByTestId('tb-clear').click();
  await page.keyboard.type('清除之后');
  await expect(doc(r).locator('em')).toHaveText('居中的斜体');
  await expect(doc(r).locator('p[style*="text-align"]')).toHaveCount(0);
  await expect(doc(r).locator('p').nth(1)).toHaveText('居中的斜体清除之后');
});

test('正文默认的段落格式：两端对齐、单倍行距、无缩进、段前段后为 0；左对齐另外记在段落上', async () => {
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

  // 默认就是两端对齐，工具栏上亮的是它；左对齐要单独记在段落上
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

  // 选回两端对齐就是回到默认：段落上不再带对齐方式
  await paras.nth(1).click();
  await expect(page.getByTestId('tb-align-left')).toHaveClass(/on/);
  await page.getByTestId('tb-align-justify').click();
  await expect(doc(r).locator('p[style*="text-align"]')).toHaveCount(0);
  await expect(paras.nth(1)).toHaveCSS('text-align', 'justify');
  await expect(page.getByTestId('tb-align-justify')).toHaveClass(/on/);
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
