/**
 * 走一遍主要界面并截图（输出到 test-shots/）。既是冒烟测试，也用来生成 README 里的配图。
 */
import { expect, test } from '@playwright/test';
import { addTag, answerPrompt, createFile, doc, launch, save, writeArticle, type Running } from './helpers';

/** 把光标移到正文末尾的按键（macOS 上 End 键只滚动、不移动光标）。 */
const DOC_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

test('界面巡览', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;

  await writeArticle(r, '关于选择', '很多时候，我们以为自己在做选择，其实只是在给已经做出的决定找理由。');
  await addTag(r, '价值观');
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-11-20T23:10');
  await page.keyboard.press('Escape');
  await page.getByTestId('add-category').click();
  await answerPrompt(r, '随感');
  await page.getByTestId('meta-category').selectOption({ label: '随感' });

  await writeArticle(r, '周末去了海边', '');
  await page.getByTestId('meta-category').selectOption({ label: '日记' });
  await doc(r).click();
  await page.keyboard.type('风很大，海是灰蓝色的。沿着栈道走了很久，听了一下午的海浪，什么也没想。');
  await addTag(r, '旅游');
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-12-05T18:40');
  await page.keyboard.press('Escape');

  await writeArticle(r, '冬夜读书', '');
  await page.getByTestId('meta-category').selectOption({ label: '日记' });
  await doc(r).click();
  await page.keyboard.type('今天下了今年的第一场雪。');
  await page.keyboard.press('Enter');
  await page.keyboard.type('晚上泡了一壶茶，把那本拖了很久的书读完了。书里有一句话：');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-center').click();
  await page.keyboard.type('人不是活一辈子，而是活那么几个瞬间。');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-center').click();
  await page.keyboard.type('明天要做的事：');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-ordered').click();
  await page.keyboard.type('给家里打电话');
  await page.keyboard.press('Enter');
  await page.keyboard.type('把报告的第三章改完');
  await page.keyboard.press('Enter');
  await page.keyboard.type('去图书馆还书');
  await addTag(r, '读书');
  await addTag(r, '生活');
  await save(r);
  await expect(doc(r).locator('em')).toHaveText('人不是活一辈子，而是活那么几个瞬间。');
  await expect(doc(r).locator('ol > li')).toHaveCount(3);
  await page.mouse.move(700, 600);
  await r.shot('tour-1-main');

  // 检索
  await page.getByTestId('search-input').fill('海');
  await expect(page.getByTestId('search-summary')).toContainText('找到 1 篇');
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('find-count')).toHaveText('1 / 2');
  await r.shot('tour-2-search');
  await page.getByTestId('find-close').click();
  await page.getByTestId('search-input').fill('');

  // 历史版本
  await page.getByTestId('article-row').filter({ hasText: '冬夜读书' }).click();
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.type('（周四前）');
  await save(r);
  await page.getByTestId('open-history').click();
  await expect(page.getByTestId('dlg-history').locator('.history-item')).toHaveCount(2);
  await r.shot('tour-3-history');
  await page.keyboard.press('Escape');

  // 深色模式
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(150);
  await r.shot('tour-4-dark');
});
