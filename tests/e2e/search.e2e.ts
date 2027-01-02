import { expect, test } from '@playwright/test';
import { addTag, createFile, doc, DOC_END, launch, MOD, rowTitles, writeArticle, type Running } from './helpers';

let r: Running;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(async () => {
  await r?.cleanup();
});

async function seed(): Promise<void> {
  await writeArticle(r, '春天', '春天来了，万物复苏。');
  await r.page.keyboard.press('Enter');
  await r.page.keyboard.type('我喜欢春天，也喜欢秋天。');
  await writeArticle(r, '工作记录', 'Today I fixed the Parser bug.');
  await r.page.keyboard.press('Enter');
  await r.page.keyboard.type('The parser is fine now; parsers are hard.');
  await writeArticle(r, '随笔', '这一篇里没有那个季节。');
  await r.page.waitForTimeout(500); // 等最后的输入同步
}

test('跨文章精确检索：标题与正文、大小写、全字匹配', async () => {
  const { page } = r;
  await seed();
  const search = page.getByTestId('search-input');

  await search.fill('春天');
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  const row = page.getByTestId('article-row').first();
  await expect(row.locator('.row-title-text mark')).toHaveText('春天'); // 标题里的匹配
  await expect(row.locator('.row-hits')).toHaveText('2 处'); // 正文里的匹配数
  await expect(row.locator('.row-excerpt mark')).toHaveText('春天');
  await expect(page.getByTestId('search-summary')).toHaveText('找到 1 篇，正文共 2 处');
  await r.shot('20-search');

  // 不区分大小写（默认）
  await search.fill('parser');
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await expect(page.locator('.row-hits')).toHaveText('3 处'); // Parser / parser / parsers
  // 区分大小写
  await page.getByTestId('search-case').click();
  await expect(page.locator('.row-hits')).toHaveText('2 处');
  await page.getByTestId('search-case').click();
  // 全字匹配：parsers 不算
  await page.getByTestId('search-word').click();
  await expect(page.locator('.row-hits')).toHaveText('2 处');
  await search.fill('pars');
  await expect(page.getByTestId('article-row')).toHaveCount(0);
  await expect(page.locator('.list-empty')).toContainText('没有找到');
  await page.getByTestId('search-word').click();
  await expect(page.getByTestId('article-row')).toHaveCount(1);

  // 精确匹配：不分词、不模糊
  await search.fill('春 天');
  await expect(page.getByTestId('article-row')).toHaveCount(0);
  await search.fill('。我');
  await expect(page.getByTestId('article-row')).toHaveCount(0); // 不跨段落
  await search.fill('苏。');
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  // 特殊字符按字面处理
  await search.fill('.*');
  await expect(page.getByTestId('article-row')).toHaveCount(0);

  // 清空后恢复完整列表
  await search.fill('');
  await expect(page.getByTestId('article-row')).toHaveCount(3);
});

test('从检索结果点进文章：文内高亮并定位；编辑后检索结果随之更新', async () => {
  const { page } = r;
  await seed();
  await page.getByTestId('search-input').fill('春天');
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('findbar')).toBeVisible();
  await expect(page.getByTestId('find-input')).toHaveValue('春天');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 2');
  await expect(doc(r).locator('.jp-find')).toHaveCount(2);
  await expect(doc(r).locator('.jp-find-active')).toHaveCount(1);
  await page.getByTestId('find-input').press('Enter');
  await expect(page.getByTestId('find-count')).toHaveText('2 / 2');
  await page.getByTestId('find-input').press('Enter');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 2'); // 到头后回到第一处

  // 在别的文章里写下这个词：检索结果里多出一篇
  await page.getByTestId('find-close').click();
  await page.getByTestId('search-input').fill('');
  await page.getByTestId('article-row').filter({ hasText: '随笔' }).click();
  await doc(r).click();
  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.type('后来想了想，其实是春天。');
  await page.getByTestId('search-input').fill('春天');
  await expect(page.getByTestId('article-row')).toHaveCount(2);
});

test('检索与类别、标签筛选叠加', async () => {
  const { page } = r;
  await seed();
  await page.getByTestId('article-row').filter({ hasText: '春天' }).click();
  await addTag(r, '季节');
  await page.getByTestId('search-input').fill('天');
  await expect.poll(async () => (await rowTitles(r)).length).toBeGreaterThanOrEqual(1);
  await page.getByTestId('nav-tag-季节').click();
  await expect.poll(() => rowTitles(r)).toEqual(['春天']);
  await page.getByTestId('search-input').fill('parser');
  await expect(page.getByTestId('article-row')).toHaveCount(0);
});

test('文内查找与替换', async () => {
  const { page } = r;
  await writeArticle(r, '查找替换', '苹果很甜，苹果很红。');
  await page.keyboard.press('Enter');
  await page.keyboard.type('我买了三个苹果。Apple 也是苹果。');

  await page.keyboard.press(`${MOD}+f`);
  const input = page.getByTestId('find-input');
  await expect(input).toBeFocused();
  await input.fill('苹果');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 4');
  await expect(doc(r).locator('.jp-find')).toHaveCount(4);
  await page.getByTestId('find-next').click();
  await page.getByTestId('find-next').click();
  await expect(page.getByTestId('find-count')).toHaveText('3 / 4');
  await page.getByTestId('find-prev').click();
  await expect(page.getByTestId('find-count')).toHaveText('2 / 4');
  await input.press('Shift+Enter');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 4');

  await input.fill('不存在的词');
  await expect(page.getByTestId('find-count')).toHaveText('无结果');
  await expect(doc(r).locator('.jp-find')).toHaveCount(0);

  // 替换一处
  await input.fill('苹果');
  await page.getByTestId('find-toggle-replace').click();
  await page.getByTestId('replace-input').fill('橘子');
  await page.getByTestId('replace-one').click();
  await expect(doc(r)).toContainText('橘子很甜，苹果很红。');
  await expect(page.getByTestId('find-count')).toHaveText('1 / 3');

  // 全部替换，然后一次撤销还原
  await page.getByTestId('replace-all').click();
  await expect(doc(r)).toHaveText('橘子很甜，橘子很红。我买了三个橘子。Apple 也是橘子。');
  await expect(page.getByTestId('find-count')).toHaveText('无结果');
  await page.getByTestId('tb-undo').click();
  await expect(doc(r)).toHaveText('橘子很甜，苹果很红。我买了三个苹果。Apple 也是苹果。');
  await page.getByTestId('tb-undo').click();
  await expect(doc(r)).toHaveText('苹果很甜，苹果很红。我买了三个苹果。Apple 也是苹果。');

  // Esc 关闭查找条，高亮消失
  await input.press('Escape');
  await expect(page.getByTestId('findbar')).toHaveCount(0);
  await expect(doc(r).locator('.jp-find')).toHaveCount(0);

  // 选中一段文字再按查找：自动带入
  await doc(r).locator('p').first().dblclick();
  await page.keyboard.press(`${MOD}+f`);
  await expect(page.getByTestId('find-input')).not.toHaveValue('');
});

test('关掉查找条，光标回到正文里找到的那一处，接着打的字就在那里；开着它在正文、标题里写着的时候点 × 关掉，光标不动', async () => {
  const { page } = r;
  await writeArticle(r, '接着写', '苹果和梨，还有苹果');
  const input = page.getByTestId('find-input');
  const close = page.getByTestId('find-close');
  await page.keyboard.press(`${MOD}+f`);
  await input.fill('苹果');
  await page.getByTestId('find-next').click(); // 焦点到了按钮上，也算在查找条里
  await expect(page.getByTestId('find-count')).toHaveText('2 / 2');
  await page.keyboard.press('Escape');
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('橘子');
  await expect(doc(r)).toHaveText('苹果和梨，还有橘子');

  await page.keyboard.press(`${MOD}+f`);
  await input.fill('苹果');
  await close.click();
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('桃');
  await expect(doc(r)).toHaveText('桃和梨，还有橘子');

  await page.keyboard.press(`${MOD}+f`);
  await input.fill('梨');
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.type('，');
  await close.click();
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('还有瓜');
  await expect(doc(r)).toHaveText('桃和梨，还有橘子，还有瓜');

  await page.keyboard.press(`${MOD}+f`);
  await input.fill('梨');
  await page.getByTestId('title-input').click();
  await close.click();
  await expect(page.getByTestId('title-input')).toBeFocused();
});

test('两个查找框都只收 500 个字，多出来的进不去；在所有文章里搜到的，点开之后文内找的是同一句；硬填进去几万个字也只是“无结果”', async () => {
  const { page } = r;
  const long = '日'.repeat(500);
  await writeArticle(r, '甲', '');
  await page.keyboard.insertText(`${long}甲`);
  await writeArticle(r, '乙', '');
  await page.keyboard.insertText(`${long}乙`);
  const search = page.getByTestId('search-input');
  await search.click();
  await page.keyboard.insertText(`${long}甲`); // 像粘贴那样，一口气放进 501 个字
  await expect(search).toHaveValue(long);
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await page.getByTestId('article-row').filter({ has: page.locator('.row-title-text', { hasText: '乙' }) }).click();
  const find = page.getByTestId('find-input');
  await expect(find).toHaveValue(long);
  await expect(page.getByTestId('find-count')).toHaveText('1 / 1');

  // 499 个字再接一个表情（占两个位置）：表情整个进不去，不是留下半个
  await find.fill('');
  await page.keyboard.insertText('日'.repeat(499) + String.fromCodePoint(0x1f600));
  await expect(find).toHaveValue('日'.repeat(499));
  await expect(page.getByTestId('find-count')).toHaveText('1 / 1');

  // 程序硬填进去的（输入框的限制管不到）：就是“无结果”，换不了东西，页面也不出错
  await page.getByTestId('find-toggle-replace').click();
  await page.getByTestId('replace-input').fill('月');
  await find.evaluate((el: HTMLInputElement, text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, '今'.repeat(40_000));
  await expect(page.getByTestId('find-count')).toHaveText('无结果');
  await expect(page.getByTestId('replace-all')).toBeDisabled();
  await page.getByTestId('replace-input').press('Enter');
  await expect(page.getByTestId('fatal-reload')).toHaveCount(0);
  await expect(doc(r)).toHaveText(`${long}乙`);
});

test('加了格式的文字照样能搜到（匹配可以跨越格式边界）', async () => {
  const { page } = r;
  await writeArticle(r, '格式', '重要');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('的事');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('情说三遍');
  await expect(doc(r).locator('strong')).toHaveText('的事');
  await page.waitForTimeout(500);

  await page.getByTestId('search-input').fill('要的事情');
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('find-count')).toHaveText('1 / 1');
  // 高亮覆盖了普通文字和加粗文字两部分
  expect((await doc(r).locator('.jp-find').allTextContents()).join('')).toBe('要的事情');
});
