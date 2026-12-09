import { expect, test } from '@playwright/test';
import { createFile, doc, launch, save, writeArticle, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

test('启动、新建文件、写一篇文章', async () => {
  r = await launch();
  await expect(r.page.locator('.welcome')).toBeVisible();
  await r.shot('01-welcome');

  await createFile(r);
  await r.shot('02-empty-workspace');

  await writeArticle(r, '第一篇日记', '今天开始用日本写日记。');
  await r.page.keyboard.press('Enter');
  await r.page.keyboard.type('这是第二段，Hello world。');
  await expect(doc(r)).toContainText('今天开始用日本写日记。');
  await expect(r.page.getByTestId('save-state')).toHaveClass(/dirty/);
  await r.shot('03-writing');

  await save(r);
  await r.shot('04-saved');
});
