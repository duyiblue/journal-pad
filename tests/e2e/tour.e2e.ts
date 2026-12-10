/**
 * 走一遍主要界面并截图（输出到 test-shots/）。既是冒烟测试，也用来生成文档里的配图：
 * 英文界面那一遍（tour-en-*）是 README 和 docs/images/ 里的图，中文界面那一遍（tour-*）是 docs/zh-CN/images/ 里的图。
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
  await page.getByTestId('tb-align-justify').click();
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

test('界面巡览（英文界面）', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;

  await writeArticle(r, 'On Choosing', 'Most of the time, when we think we are making a choice, we are only finding reasons for a decision already made.', 'Diary');
  await addTag(r, 'values');
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-11-20T23:10');
  await page.keyboard.press('Escape');
  await page.getByTestId('add-category').click();
  await answerPrompt(r, 'Thoughts');
  await page.getByTestId('meta-category').selectOption({ label: 'Thoughts' });

  await writeArticle(r, 'A Weekend by the Sea', '');
  await page.getByTestId('meta-category').selectOption({ label: 'Diary' });
  await doc(r).click();
  await page.keyboard.type(
    'The wind was strong and the sea was a grey blue. I walked along the boardwalk by the sea for a long time, listening to the waves all afternoon and thinking about nothing.',
  );
  await addTag(r, 'travel');
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-12-05T18:40');
  await page.keyboard.press('Escape');

  await writeArticle(r, 'Reading on a Winter Night', '');
  await page.getByTestId('meta-category').selectOption({ label: 'Diary' });
  await doc(r).click();
  await page.keyboard.type('The first snow of the year fell today.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('In the evening I made a pot of tea and finally finished the book I had put off for so long. There is a line in it:');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-center').click();
  await page.keyboard.type('We don’t live a whole life so much as a handful of moments.');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-justify').click();
  await page.keyboard.type('Things to do tomorrow:');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-ordered').click();
  await page.keyboard.type('Call home');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Finish chapter three of the report');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Return the books to the library');
  await addTag(r, 'reading');
  await addTag(r, 'life');
  await save(r);
  await expect(doc(r).locator('em')).toHaveText('We don’t live a whole life so much as a handful of moments.');
  await expect(doc(r).locator('ol > li')).toHaveCount(3);
  await page.mouse.move(700, 600);
  await r.shot('tour-en-1-main');

  // 检索
  await page.getByTestId('search-input').fill('sea');
  await expect(page.getByTestId('search-summary')).toContainText('Found 1 entry, 2 matches in the text');
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('find-count')).toHaveText('1 / 2');
  await r.shot('tour-en-2-search');
  await page.getByTestId('find-close').click();
  await page.getByTestId('search-input').fill('');

  // 历史版本
  await page.getByTestId('article-row').filter({ hasText: 'Reading on a Winter Night' }).click();
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.type(' (before Thursday)');
  await save(r);
  await page.getByTestId('open-history').click();
  await expect(page.getByTestId('dlg-history').locator('.history-item')).toHaveCount(2);
  await r.shot('tour-en-3-history');
  await page.keyboard.press('Escape');

  // 深色模式
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(150);
  await r.shot('tour-en-4-dark');
});
