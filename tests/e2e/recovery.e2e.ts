import { expect, test } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFile, doc, launch, MOD, openFile, save, writeArticle, type Running } from './helpers';

let r: Running;
let r2: Running | undefined;
test.afterEach(async () => {
  await r2?.cleanup();
  r2 = undefined;
  await r?.cleanup();
});

const recoveryFiles = (run: Running): Promise<string[]> => readdir(join(run.userData, 'recovery')).catch(() => []);

test('程序被强行杀掉：重新打开时可以恢复没保存的内容', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '崩溃测试', '这一段已经保存。');
  await save(r);
  expect(await recoveryFiles(r)).toEqual([]);

  await r.page.keyboard.press('Enter');
  await r.page.keyboard.type('这一段还没来得及保存，程序就崩溃了。');
  await writeArticle(r, '崩溃前新建的文章', '从来没保存过的新文章。');
  // 什么都不做，等几秒：恢复数据应当已经自动落盘
  await r.page.waitForTimeout(3000);
  const files = await recoveryFiles(r);
  expect(files.length).toBe(1);
  const journal = await readFile(join(r.userData, 'recovery', files[0]!));
  expect(journal.includes(Buffer.from('崩溃'))).toBe(false); // 恢复数据同样是加密的

  await r.kill(); // kill -9：没有任何善后的机会

  r2 = await launch({ dir: r.dir });
  const p2 = r2.page;
  await openFile(r2);
  await expect(p2.getByTestId('dlg-recovery')).toBeVisible();
  await expect(p2.getByTestId('dlg-recovery')).toContainText('2');
  await r2.shot('10-recovery-dialog');
  await p2.getByTestId('recovery-apply').click();
  await expect(p2.getByTestId('dlg-recovery')).toHaveCount(0);

  await expect(p2.getByTestId('article-row')).toHaveCount(2);
  await expect(p2.getByTestId('save-state')).toHaveClass(/dirty/); // 恢复回来的是“未保存的修改”
  await p2.getByTestId('article-row').filter({ hasText: '崩溃测试' }).click();
  await expect(doc(r2)).toContainText('这一段已经保存。');
  await expect(doc(r2)).toContainText('这一段还没来得及保存，程序就崩溃了。');
  await p2.getByTestId('article-row').filter({ hasText: '崩溃前新建的文章' }).click();
  await expect(doc(r2)).toHaveText('从来没保存过的新文章。');

  await save(r2);
  expect(await recoveryFiles(r2)).toEqual([]);
});

test('崩溃后选择放弃恢复：文件保持上次保存的样子', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '原样', '保存过的内容。');
  await save(r);
  await r.page.keyboard.type('不想要的内容。');
  await r.page.waitForTimeout(2500);
  await r.kill();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('dlg-recovery')).toBeVisible();
  await r2.queueAnswer(0); // 确认“放弃”
  await r2.page.getByTestId('recovery-discard').click();
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('保存过的内容。');
  await expect(r2.page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  expect(await recoveryFiles(r2)).toEqual([]);
});

test('界面重新加载后回到原来的文件，未保存的内容还在', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '重新加载', '第一段。');
  await save(r);
  await page.keyboard.type('未保存的第二句。');
  await page.waitForTimeout(600); // 等内容同步到主进程

  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.getByTestId('dlg-open')).toHaveCount(0); // 不需要重新输入密码
  await expect(doc(r)).toHaveText('第一段。未保存的第二句。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await doc(r).click();
  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.type('继续写。');
  await save(r);
  await expect(doc(r)).toHaveText('第一段。未保存的第二句。继续写。');
});

test('界面进程崩溃：提示后重新加载，内容不丢', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '界面崩溃', '崩溃前写的内容。');
  await page.waitForTimeout(700);

  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer());
  await expect.poll(async () => (await r.shownMessages()).some((m) => m.message.includes('界面进程意外退出'))).toBe(true);
  // 主进程里的内容完好：恢复数据已经写盘
  await expect.poll(async () => (await recoveryFiles(r)).length).toBe(1);

  // 界面进程换了一个新的；从主进程这边读取新界面里的内容来核对
  const read = (selector: string, prop: 'textContent' | 'value'): Promise<string | null> =>
    r.app.evaluate(
      async ({ BrowserWindow }, arg) => {
        const wc = BrowserWindow.getAllWindows()[0]!.webContents;
        if (wc.isCrashed() || wc.isLoading()) return null;
        return (await wc.executeJavaScript(
          `(() => { const el = document.querySelector(${JSON.stringify(arg.selector)}); return el ? el[${JSON.stringify(arg.prop)}] : null; })()`,
        )) as string | null;
      },
      { selector, prop },
    );
  await expect.poll(() => read('.page-body .jp-doc', 'textContent'), { timeout: 20_000 }).toBe('崩溃前写的内容。');
  await expect.poll(() => read('[data-testid="title-input"]', 'value')).toBe('界面崩溃');
  await expect.poll(() => read('[data-testid="dlg-open"]', 'textContent')).toBeNull(); // 没有再要求输入密码
});
