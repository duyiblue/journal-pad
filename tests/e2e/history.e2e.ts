import { expect, test } from '@playwright/test';
import { createFile, doc, dragOver, launch, MOD, rowTitles, save, sendCommand, spot, writeArticle, type Running } from './helpers';

let r: Running;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(async () => {
  await r?.cleanup();
});

test('历史版本与历次修改时间：查看、恢复、恢复后可撤销', async () => {
  const { page } = r;
  await writeArticle(r, '版本测试', '第一版的内容。');
  await expect(page.getByTestId('open-history')).toContainText('尚未保存过');
  await save(r);

  await doc(r).click();
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.type('第二版，完全重写了。');
  await save(r);
  await page.keyboard.type('第三版又加了一句。');
  await save(r);
  await expect(page.getByTestId('open-history')).toContainText('共 3 次');

  await page.getByTestId('open-history').click();
  const dlg = page.getByTestId('dlg-history');
  await expect(dlg).toBeVisible();
  await expect(dlg.locator('.history-item')).toHaveCount(3); // 当前版本 + 两个旧版本
  await expect(dlg.locator('.history-item[data-kind="current"]')).toContainText('当前版本');
  await expect(dlg.locator('.history-item[data-kind="version"]')).toHaveCount(2);
  // 默认选中最近的旧版本
  await expect(dlg.locator('.history-doc')).toHaveText('第二版，完全重写了。');
  await r.shot('30-history');
  // 最早的版本
  await dlg.locator('.history-item[data-kind="version"]').last().click();
  await expect(dlg.locator('.history-doc')).toHaveText('第一版的内容。');
  await page.getByTestId('history-restore').click();
  await expect(dlg).toHaveCount(0);

  await expect(doc(r)).toHaveText('第一版的内容。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/); // 恢复只是一次普通修改，需要保存
  // 可以撤销
  await doc(r).click();
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('第二版，完全重写了。第三版又加了一句。');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  // 重做并保存：又多一条修改记录，被替换掉的第三版成为历史版本
  await page.keyboard.press(`${MOD}+Shift+z`);
  await save(r);
  await expect(page.getByTestId('open-history')).toContainText('共 4 次');
  await page.getByTestId('open-history').click();
  await expect(dlg.locator('.history-item[data-kind="version"]')).toHaveCount(3);
  await expect(dlg.locator('.history-doc')).toHaveText('第二版，完全重写了。第三版又加了一句。');
});

test('恢复历史版本会连标题一起换；撤销这一步，正文和标题一起回来（包括还没保存过的那个标题）', async () => {
  const { page } = r;
  const title = page.getByTestId('title-input');
  await writeArticle(r, '最初的标题', '第一版。');
  await save(r);
  await title.fill('改过的标题');
  await doc(r).click();
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.type('第二版。');
  await save(r);
  await title.fill('刚想好、还没保存的标题');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  await page.getByTestId('open-history').click();
  const dlg = page.getByTestId('dlg-history');
  await dlg.locator('.history-item[data-kind="version"]').last().click();
  await expect(dlg.locator('.history-doc')).toHaveText('第一版。');
  await page.getByTestId('history-restore').click();
  await expect(dlg).toHaveCount(0);
  await expect(doc(r)).toHaveText('第一版。');
  await expect(title).toHaveValue('最初的标题');
  await expect(page.getByTestId('article-row').first()).toContainText('最初的标题');

  // 撤销：两样一起回来。恢复之前光标在标题框里；恢复之后它在正文里，直接按撤销就行
  await expect(doc(r)).toBeFocused();
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('第二版。');
  await expect(title).toHaveValue('刚想好、还没保存的标题');
  await expect(page.getByTestId('article-row').first()).toContainText('刚想好、还没保存的标题');
  // 重做：又一起过去
  await page.keyboard.press(`${MOD}+Shift+z`);
  await expect(doc(r)).toHaveText('第一版。');
  await expect(title).toHaveValue('最初的标题');
  // 再撤销回来并保存：文件里是撤销之后的样子
  await page.keyboard.press(`${MOD}+z`);
  await expect(title).toHaveValue('刚想好、还没保存的标题');
  await save(r);
  await expect(page.getByTestId('article-row').first()).toContainText('刚想好、还没保存的标题');
  await expect(doc(r)).toHaveText('第二版。');
});

test('有未保存修改时，历史里会标出“正在编辑”和“上次保存的版本”', async () => {
  const { page } = r;
  await writeArticle(r, '草稿', '已保存。');
  await save(r);
  await page.keyboard.type('未保存。');
  await page.getByTestId('open-history').click();
  const dlg = page.getByTestId('dlg-history');
  await expect(dlg.locator('.history-item[data-kind="unsaved"]')).toContainText('正在编辑');
  await expect(dlg.locator('.history-item[data-kind="current"]')).toContainText('上次保存的版本');
  await expect(dlg.locator('.history-doc')).toHaveText('已保存。未保存。');
});

test('回收站：删除、查看、还原、永久删除、清空', async () => {
  const { page } = r;
  await writeArticle(r, '留下的', '保留');
  await writeArticle(r, '要删的', '删除我');
  await writeArticle(r, '也要删的', '也删除我');
  await save(r);

  await page.getByTestId('article-row').filter({ hasText: /^要删的/ }).click();
  await sendCommand(r, 'trashArticle');
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await expect(page.getByTestId('nav-trash')).toContainText('1');
  await expect(page.getByTestId('nav-category-日记')).toContainText('2'); // 回收站里的不计入
  // 删除后自动选中相邻的一篇
  await expect(page.getByTestId('title-input')).not.toHaveValue('要删的');

  // 回收站里只读查看
  await page.getByTestId('nav-trash').click();
  expect(await rowTitles(r)).toEqual(['要删的']);
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  await expect(doc(r)).toHaveText('删除我');
  await expect(doc(r)).toHaveAttribute('contenteditable', 'false');
  await expect(page.getByTestId('title-input')).toBeDisabled();
  await expect(page.getByTestId('tb-bold')).toBeDisabled();

  // 还原
  await page.getByTestId('restore-article').click();
  await expect(page.getByTestId('trash-banner')).toHaveCount(0);
  await expect(doc(r)).toHaveAttribute('contenteditable', 'true');
  await expect(page.getByTestId('nav-trash')).toContainText('0');
  await page.getByTestId('nav-all').click();
  await expect(page.getByTestId('article-row')).toHaveCount(3);

  // 再删两篇，永久删除其中一篇
  await page.getByTestId('article-row').filter({ hasText: /^要删的/ }).click();
  await sendCommand(r, 'trashArticle');
  await page.getByTestId('article-row').filter({ hasText: '也要删的' }).click();
  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await page.getByTestId('article-row').filter({ hasText: '也要删的' }).click();
  await r.queueAnswer(1); // 先取消
  await page.getByTestId('purge-article').click();
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await r.queueAnswer(0);
  await page.getByTestId('purge-article').click();
  await expect(page.getByTestId('article-row')).toHaveCount(1);

  // 清空回收站
  await r.queueAnswer(0);
  await page.getByTestId('empty-trash').click();
  await expect(page.getByTestId('article-row')).toHaveCount(0);
  await expect(page.locator('.list-empty')).toContainText('回收站是空的');
  await page.getByTestId('nav-all').click();
  expect(await rowTitles(r)).toEqual(['留下的']);
  await save(r);
});

test('历史版本的预览、回收站里的文章：用鼠标选中的字标在屏幕上，接着点右键也还选中着，能复制', async () => {
  const { page } = r;
  await writeArticle(r, '旧日记', '甲乙丙丁戊己庚辛 hello');
  await save(r);
  await page.keyboard.type('，又写了几个字');
  await save(r);
  const marked = (): Promise<string> => page.evaluate(() => getSelection()!.toString());

  await page.getByTestId('open-history').click();
  await dragOver(r, '丙丁戊', page.locator('.history-doc .jp-doc'));
  await expect.poll(marked).toBe('丙丁戊');
  await page.keyboard.press('Escape');

  // 刚从列表里点开，焦点还在列表上：双击一个词，再拖过几个字
  await sendCommand(r, 'trashArticle');
  await page.getByTestId('nav-trash').click();
  await page.getByTestId('article-row').click();
  await expect(page.getByTestId('trash-banner')).toBeVisible();
  const word = await spot(r, 'hello');
  await page.mouse.dblclick(word.mid, word.y, { delay: 60 });
  await expect.poll(marked).toBe('hello');
  await dragOver(r, '丙丁戊');
  await expect.poll(marked).toBe('丙丁戊');
  await expect(page.getByTestId('word-count')).toHaveText('已选 3 / 16 字');
  const inside = await spot(r, '丁');
  await page.mouse.click(inside.mid, inside.y, { button: 'right' });
  expect((await r.menus()).at(-1)!.find((i) => i.label === '复制')).toMatchObject({ enabled: true });
  expect(await marked()).toBe('丙丁戊');
});

test('新建后什么都没写就离开的空文章不会留下', async () => {
  const { page } = r;
  await writeArticle(r, '正经文章', '有内容');
  await page.getByTestId('new-article').click();
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await page.getByTestId('article-row').filter({ hasText: '正经文章' }).click();
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  // 写了标题的就会留下
  await page.getByTestId('new-article').click();
  await page.getByTestId('title-input').fill('只有标题');
  await page.getByTestId('article-row').filter({ hasText: '正经文章' }).click();
  await expect(page.getByTestId('article-row')).toHaveCount(2);
});
