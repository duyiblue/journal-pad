import { expect, test } from '@playwright/test';
import { constants } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFile, doc, launch, newTempDir, ROOT, save, writeArticle, type Running } from './helpers';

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

test('软件放在名字带特殊符号的文件夹里也打得开，界面之外的文件照样读不到', async () => {
  // 真的拷一份过去：用符号链接的话，程序会顺着它找回原来的位置。
  const dir = await newTempDir();
  const root = join(dir, '[归档] 100% ~旧的 C#');
  for (const name of ['out', 'package.json']) await cp(join(ROOT, name), join(root, name), { recursive: true, mode: constants.COPYFILE_FICLONE });
  r = await launch({ dir, root });
  await expect(r.page.locator('.welcome')).toBeVisible();
  // 页面、样式和脚本之外，自带的字体也读得到
  expect(await r.page.evaluate(async () => (await document.fonts.load('16px "LXGW WenKai"', '日')).length)).toBe(1);

  const open = (path: string): Promise<string> =>
    r.app.evaluate(async ({ BrowserWindow }, url) => {
      const win = new BrowserWindow({ show: false });
      return win.loadURL(url).then(() => 'opened', (e: { code: string }) => e.code).finally(() => win.destroy());
    }, pathToFileURL(join(root, path)).href);
  expect(await open('out/renderer/index.html')).toBe('opened');
  expect(await open('package.json')).toBe('ERR_BLOCKED_BY_CLIENT');
});
