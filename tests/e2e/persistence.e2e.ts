import { expect, test } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  clickWindowClose,
  createFile,
  doc,
  launch,
  MOD,
  openFile,
  PW,
  save,
  sendCommand,
  windowCount,
  writeArticle,
  type Running,
} from './helpers';

let r: Running;
let r2: Running | undefined;
test.afterEach(async () => {
  await r2?.cleanup();
  r2 = undefined;
  await r?.cleanup();
});

const CLOSE_PROMPT = /有未保存的更改/;

test('保存、退出、用密码重新打开：内容和格式都在；磁盘上没有明文', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '我的第一篇', '这一句会加粗。');
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await page.keyboard.press(`${MOD}+b`);
  await page.keyboard.type('列表一');
  await page.getByTestId('tb-bullet').click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('列表二');
  await save(r);

  const raw = await readFile(r.file());
  expect(raw.length % 65536).toBe(0);
  expect(raw.subarray(0, 6).toString()).toBe('JNLPAD');
  for (const secret of ['我的第一篇', '这一句会加粗', '列表', '日记', 'paragraph', 'bulletList']) {
    expect(raw.includes(Buffer.from(secret)), secret).toBe(false);
  }
  // 没有未保存的改动时，关窗口不会有任何提示
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r)).toBe(0);
  expect(await r.shownMessages()).toEqual([]);
  await r.close();

  // —— 重新启动 ——
  r2 = await launch({ dir: r.dir });
  const p2 = r2.page;
  await expect(p2.locator('.recent-item')).toContainText('日记');
  await p2.locator('.recent-item').click();
  await expect(p2.getByTestId('dlg-open')).toBeVisible();

  // 密码错误
  await p2.getByTestId('pw-input').fill('not-the-password');
  await p2.getByTestId('pw-submit').click();
  await expect(p2.getByTestId('pw-error')).toContainText('密码不正确');
  await expect(p2.getByTestId('workspace')).toHaveCount(0);
  // 连着错几次之后，多给一点提示
  await expect(p2.getByTestId('pw-hint')).toHaveCount(0);
  for (const guess of ['still-wrong', 'wrong-again']) {
    await p2.getByTestId('pw-input').fill(guess);
    await p2.getByTestId('pw-input').press('Enter');
    await expect(p2.getByTestId('pw-submit')).toHaveText('打开');
  }
  await expect(p2.getByTestId('pw-hint')).toContainText('自动备份');

  // 密码正确
  await p2.getByTestId('pw-input').fill(PW);
  await p2.getByTestId('pw-input').press('Enter');
  await expect(p2.getByTestId('workspace')).toBeVisible();
  await expect(p2.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(p2.getByTestId('title-input')).toHaveValue('我的第一篇');
  await expect(doc(r2).locator('strong')).toHaveText('这一句会加粗。');
  await expect(doc(r2).locator('ul > li')).toHaveText(['列表一', '列表二']);
  await expect(p2.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await expect(p2.getByTestId('nav-category-日记')).toContainText('1');
});

test('关窗口时有未保存的改动：取消 / 不保存 / 保存', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '关闭提示', '已保存的内容。');
  await save(r);
  await page.keyboard.type('一时冲动的大改。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  // 取消：窗口还在，内容还在，仍是未保存
  await r.queueAnswer(2);
  await clickWindowClose(r);
  await expect.poll(async () => (await r.shownMessages()).length).toBe(1);
  const prompt = (await r.shownMessages())[0]!;
  expect(prompt.message).toMatch(CLOSE_PROMPT);
  expect(prompt.buttons).toEqual(['保存', '不保存', '取消']);
  expect(await windowCount(r)).toBe(1);
  await expect(doc(r)).toHaveText('已保存的内容。一时冲动的大改。');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);

  // 不保存：窗口关闭，文件回到上次保存的样子，也不留恢复数据
  await r.queueAnswer(1);
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r)).toBe(0);
  expect(await readdir(join(r.userData, 'recovery')).catch(() => [])).toEqual([]);
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(r2.page.getByTestId('workspace')).toBeVisible();
  await expect(r2.page.getByTestId('dlg-recovery')).toHaveCount(0);
  await expect(doc(r2)).toHaveText('已保存的内容。');

  // 这次选“保存”
  await doc(r2).click();
  await r2.page.keyboard.press(`${MOD}+End`);
  await r2.page.keyboard.type('这次要留下。');
  await r2.queueAnswer(0);
  await clickWindowClose(r2);
  await expect.poll(() => windowCount(r2!)).toBe(0);
  await r2.close();

  const r3 = await launch({ dir: r.dir });
  try {
    await openFile(r3);
    await expect(doc(r3)).toHaveText('已保存的内容。这次要留下。');
  } finally {
    await r3.cleanup();
  }
});

test('“关闭文件”回到欢迎页；“放弃未保存的修改”回到上次保存', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '甲', '甲的原文。');
  await save(r);
  await page.keyboard.type('不想要的修改。');
  await writeArticle(r, '乙（不该留下）', '乙的内容');
  await expect(page.getByTestId('article-row')).toHaveCount(2);

  // 放弃未保存的修改
  await r.queueAnswer(0);
  await sendCommand(r, 'revert');
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await page.getByTestId('article-row').first().click();
  await expect(doc(r)).toHaveText('甲的原文。');

  // 关闭文件（无改动，直接回欢迎页）
  await sendCommand(r, 'closeFile');
  await expect(page.locator('.welcome')).toBeVisible();
  await expect(page.locator('.recent-item')).toHaveCount(1);

  // 再打开，改一点，关闭文件时选“取消”
  await page.locator('.recent-item').click();
  await page.getByTestId('pw-input').fill(PW);
  await page.getByTestId('pw-submit').click();
  await expect(page.getByTestId('workspace')).toBeVisible();
  await doc(r).click();
  await page.keyboard.type('改一点');
  await r.queueAnswer(2);
  await sendCommand(r, 'closeFile');
  await expect.poll(async () => (await r.shownMessages()).some((m) => CLOSE_PROMPT.test(m.message))).toBe(true);
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
});

test('另存为：写到新文件并从此改用它，原文件保持原样；这个快捷键不会被编辑器当成“删除线”', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  const title = (): Promise<string> => r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle());
  await writeArticle(r, '原件', '第一版');
  await save(r);
  const original = await readFile(r.file());

  await page.keyboard.type('，另存之前又写了一句');
  // 选中全部文字再按快捷键：按键要是漏给了编辑器，选中的文字会被加上删除线。
  await page.keyboard.press(`${MOD}+a`);

  // 在“保存到…”对话框里点了取消：什么都不变
  await page.keyboard.press(`${MOD}+Shift+s`);
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  expect(await title()).toBe('● 日记 — 日本');

  const copy = r.file('副本.jp');
  await r.queueSave(copy);
  await page.keyboard.press(`${MOD}+Shift+s`);
  await expect.poll(title).toBe('副本 — 日本');
  await expect(page.locator('.toast')).toContainText('已另存为');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await expect(doc(r).locator('s')).toHaveCount(0);
  await expect(doc(r)).toHaveText('第一版，另存之前又写了一句');
  expect((await readFile(r.file())).equals(original)).toBe(true);

  // 之后的保存都写进新文件
  await page.keyboard.press('ArrowRight');
  await page.keyboard.type('。后来的保存');
  await save(r);
  expect((await readFile(r.file())).equals(original)).toBe(true);
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2, copy);
  await expect(r2.page.getByTestId('workspace')).toBeVisible();
  await expect(doc(r2)).toHaveText('第一版，另存之前又写了一句。后来的保存');
  // 原文件还是另存之前最后一次保存的样子（密码相同）
  await sendCommand(r2, 'closeFile');
  await expect(r2.page.getByTestId('welcome-open')).toBeVisible();
  await openFile(r2, r2.file());
  await expect(r2.page.getByTestId('workspace')).toBeVisible();
  await expect(doc(r2)).toHaveText('第一版');
});

test('Ctrl+S 与 ⌘S 都能保存；标题栏和状态栏反映未保存状态', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  const title = (): Promise<string> => r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle());

  expect(await title()).toBe('日记 — 日本');
  await writeArticle(r, '保存测试', '内容');
  await expect.poll(title).toBe('● 日记 — 日本');
  await expect(page.locator('.article-row .dirty-dot')).toHaveCount(1);

  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await expect.poll(title).toBe('日记 — 日本');
  await expect(page.locator('.article-row .dirty-dot')).toHaveCount(0);

  await page.keyboard.type('再改');
  await expect.poll(title).toBe('● 日记 — 日本');
  await page.keyboard.press(`${MOD}+s`);
  await expect.poll(title).toBe('日记 — 日本');
  // 点状态栏也能保存
  await page.keyboard.type('三改');
  await page.getByTestId('save-state').click();
  await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
});
