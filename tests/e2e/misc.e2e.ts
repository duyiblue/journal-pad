import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  clickMenu,
  clickWindowClose,
  createFile,
  doc,
  launch,
  MOD,
  newTempDir,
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

test('从 Word / 网页粘贴，改成带格式：常见格式保留，表格成为表格，不支持的内容只留文字，不执行脚本、不加载外部资源', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '粘贴', '');
  const html = `
    <p class="MsoNormal"><b><span style="font-size:16.0pt;font-family:宋体">粘贴来的标题</span></b></p>
    <p class="MsoNormal"><span style="font-size:10.5pt">正文里有<i>斜体</i>和<u>下划线</u>，还有<a href="https://example.com/x">一个链接</a>。</span></p>
    <ul><li>项目一</li><li>项目二</li></ul>
    <table><tr><td>表格里的字</td></tr></table>
    <img src="https://example.com/tracker.png" onerror="window.__pwned = 1">
    <script>window.__pwned = 2</script>
    <p style="font-size: 1.5em">相对字号会被忽略</p>
    <p><span style="letter-spacing: 2px">只有字距</span>和<span style="opacity: 0.8; font-size: 1.2em">透明度加相对字号</span></p>
    <p><span style="font-family: KaiTi"><span style="color: blue"><span style="font-size: 14pt">套了三层</span></span></span></p>`;
  await doc(r).evaluate((el, markup) => {
    const data = new DataTransfer();
    data.setData('text/html', markup);
    data.setData('text/plain', '网页自己给的纯文字');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
  await expect(doc(r)).toHaveText('网页自己给的纯文字');
  await page.getByTestId('paste-rich').click();

  await expect(doc(r).locator('strong')).toHaveText('粘贴来的标题');
  await expect(doc(r).locator('span[style*="font-size: 16pt"]')).toHaveText('粘贴来的标题');
  await expect(doc(r).locator('span[style*="font-family"]').first()).toHaveText('粘贴来的标题');
  await expect(doc(r).locator('span[style*="font-size: 10.5pt"]').first()).toBeVisible();
  await expect(doc(r).locator('em')).toHaveText('斜体');
  await expect(doc(r).locator('u')).toHaveText('下划线');
  await expect(doc(r).locator('ul > li')).toHaveText(['项目一', '项目二']);
  await expect(doc(r)).toContainText('一个链接');
  // 表格是正文里的一个物体：成为表格（没有题注），里面的字照样在
  await expect(doc(r).locator('figure[data-kind="table"] td')).toHaveText(['表格里的字']);
  await expect(doc(r).locator('figcaption')).toHaveClass(/is-empty/);
  await expect(doc(r).locator('a, img, script')).toHaveCount(0);
  await expect(doc(r).locator('p', { hasText: '相对字号会被忽略' }).locator('span[style]')).toHaveCount(0);
  // 只带这里没有的样式的 <span>：粘贴进来就是没有格式的字（不留一个什么都没设的 <span>）。颜色见 color.e2e.ts
  await expect(doc(r).locator('p', { hasText: '只有字距' })).toHaveText('只有字距和透明度加相对字号');
  await expect(doc(r).locator('p', { hasText: '只有字距' }).locator('span')).toHaveCount(0);
  // （只看段落里的字：表格左上角的小方块、四角的把手也是 <span>，它们是表格自己的控件）
  await expect(doc(r).locator('p span:not([style])')).toHaveCount(0);
  // 套了几层的 <span>：外层的字体、里层的字号都留着
  await expect(doc(r).locator('span[style*="font-family: KaiTi"][style*="font-size: 14pt"]')).toHaveText('套了三层');
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();

  // 保存后重新打开仍然一致
  await save(r);
  const before = await doc(r).innerHTML();
  await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(doc(r).locator('strong')).toHaveText('粘贴来的标题');
  expect(await doc(r).innerHTML()).toBe(before);
});

test('双击文件 / 命令行带文件路径启动：直接进入输入密码', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '启动参数', '内容');
  await save(r);
  const file = r.file();
  await r.close();

  r2 = await launch({ dir: r.dir, args: [file] });
  await expect(r2.page.getByTestId('dlg-open')).toBeVisible();
  await expect(r2.page.getByTestId('dlg-open')).toContainText('日记');
  await r2.page.getByTestId('pw-input').fill(PW);
  await r2.page.getByTestId('pw-submit').click();
  await expect(doc(r2)).toHaveText('内容');
});

test('保存失败（目录只读）：明确提示，内容不丢，恢复后可以再存', async () => {
  test.skip(process.platform === 'win32', '依赖 POSIX 权限');
  r = await launch();
  const dir = join(r.dir, '只读目录');
  await mkdir(dir);
  const file = join(dir, '日记.jp');
  await createFile(r, file);
  await writeArticle(r, '磁盘出问题', '这段内容不能丢。');
  await save(r);
  await r.page.keyboard.type('磁盘变成只读之后写的。');

  await chmod(dir, 0o500);
  try {
    await r.page.keyboard.press('Control+s');
    await expect.poll(async () => (await r.shownMessages()).some((m) => m.message === '保存没有成功')).toBe(true);
    const failure = (await r.shownMessages()).find((m) => m.message === '保存没有成功')!;
    expect(failure.detail).toContain('没有读写权限');
    expect(failure.detail).toContain('你的修改也都还在');
    await expect(r.page.getByTestId('save-state')).toHaveClass(/dirty/);
    await expect(doc(r)).toHaveText('这段内容不能丢。磁盘变成只读之后写的。');
  } finally {
    await chmod(dir, 0o700);
  }
  await save(r);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2, file);
  await expect(doc(r2)).toHaveText('这段内容不能丢。磁盘变成只读之后写的。');
});

test('文件被别的程序改过：保存前先问，取消则什么都不动', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '共同的文章', '原始内容。');
  await save(r);

  // 另一个程序（这里用第二个实例模拟）打开同一个文件，修改并保存
  r2 = await launch({ dir: await newTempDir() });
  await openFile(r2, r.file());
  await expect(doc(r2)).toHaveText('原始内容。');
  await doc(r2).click();
  await r2.page.keyboard.type('另一个程序写的。');
  await save(r2);
  await r2.cleanup();
  r2 = undefined;

  await r.page.keyboard.type('这边写的。');
  await r.queueAnswer(1); // 取消
  await r.page.keyboard.press('Control+s');
  await expect.poll(async () => (await r.shownMessages()).some((m) => m.message.includes('被其他程序修改过'))).toBe(true);
  const prompt = (await r.shownMessages()).find((m) => m.message.includes('被其他程序修改过'))!;
  expect(prompt.buttons).toEqual(['仍然保存', '取消']);
  await expect(r.page.getByTestId('save-state')).toHaveClass(/dirty/);

  await r.queueAnswer(0); // 仍然保存
  await save(r);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(doc(r2)).toContainText('这边写的。');
});

test('文件被误删之后按保存（哪怕没有改动）：会提示，确认后按原样重新写出来', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '还开着', '文件被删掉了，但内容还在窗口里。');
  await save(r);
  await unlink(r.file());

  // 默认回答是“取消”：什么都不做
  await r.page.keyboard.press(`${MOD}+s`);
  await expect.poll(async () => (await r.shownMessages()).some((m) => m.message.includes('不在原来的位置'))).toBe(true);
  expect((await r.shownMessages()).at(-1)!.buttons).toEqual(['仍然保存', '取消']);
  expect(existsSync(r.file())).toBe(false);

  await r.queueAnswer(0); // 仍然保存
  await r.page.keyboard.press(`${MOD}+s`);
  await expect.poll(() => existsSync(r.file())).toBe(true);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(doc(r2)).toHaveText('文件被删掉了，但内容还在窗口里。');
});

test('自动备份：重新打开后的第一次保存会留一份旧文件；备份要复制出来才能打开', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '备份', '第一版。');
  await save(r);
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  await expect(doc(r2)).toHaveText('第一版。');
  await doc(r2).click();
  await r2.page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await r2.page.keyboard.type('第二版。');
  await save(r2);

  const root = join(r2.userData, 'backups');
  const [folder] = await readdir(root);
  const [name] = await readdir(join(root, folder!));
  expect(name).toMatch(/^\d{4}-\d{2}-\d{2}\.jp$/);
  const backup = join(root, folder!, name!);

  // 直接打开备份文件夹里的那一份：不等输入密码就说明原因
  await sendCommand(r2, 'closeFile');
  await expect(r2.page.getByTestId('welcome-open')).toBeVisible();
  await r2.queueOpen(backup);
  await r2.page.getByTestId('welcome-open').click();
  await expect.poll(async () => (await r2!.shownMessages()).some((m) => m.message.includes('自动备份文件夹'))).toBe(true);
  await expect(r2.page.getByTestId('dlg-open')).toHaveCount(0);

  // 复制出来就可以打开：是第二次保存之前的样子
  const restored = r2.file('找回来的.jp');
  await copyFile(backup, restored);
  await openFile(r2, restored);
  await expect(r2.page.getByTestId('workspace')).toBeVisible();
  await expect(doc(r2)).toHaveText('第一版。');
});

test('两个窗口各开一个文件，互不影响', async () => {
  r = await launch();
  await createFile(r, r.file('甲.jp'));
  await writeArticle(r, '甲文件的文章', '甲的内容');
  await save(r);

  const [second] = await Promise.all([r.app.waitForEvent('window'), clickMenu(r, '窗口', '新建窗口')]);
  await expect.poll(() => windowCount(r)).toBe(2);
  await expect(second.locator('.welcome')).toBeVisible();
  await r.queueSave(r.file('乙.jp'));
  await second.getByTestId('welcome-new').click();
  await second.getByTestId('pw-input').fill('another-password-for-b');
  await second.getByTestId('pw-again').fill('another-password-for-b');
  await second.getByTestId('pw-ack').check();
  await second.getByTestId('pw-submit').click();
  await expect(second.getByTestId('workspace')).toBeVisible();
  await expect(second.getByTestId('article-row')).toHaveCount(0);
  await second.getByTestId('new-article').click();
  await second.getByTestId('prompt-input').fill('随感');
  await second.getByTestId('prompt-ok').click();
  await second.getByTestId('title-input').fill('乙文件的文章');

  // 第一个窗口不受影响
  await expect(r.page.getByTestId('article-row')).toHaveCount(1);
  await expect(r.page.getByTestId('title-input')).toHaveValue('甲文件的文章');
  await expect(r.page.getByTestId('nav-category-随感')).toHaveCount(0);
  await expect(r.page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  await expect(second.getByTestId('save-state')).toHaveClass(/dirty/);
  const titles = await r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()).sort());
  expect(titles).toEqual(['● 乙 — 日本', '甲 — 日本']);
});

test('两个窗口同时另存为同一个新文件：后动手的被拦下，它的内容原样留着；先动手的没写成，位置就让出来', async () => {
  r = await launch();
  await createFile(r, r.file('甲.jp'));
  await writeArticle(r, '甲的文章', '甲的内容');
  const [second] = await Promise.all([r.app.waitForEvent('window'), clickMenu(r, '窗口', '新建窗口')]);
  const other = { ...r, page: second };
  await createFile(other, r.file('乙.jp'));
  await writeArticle(other, '乙的文章', '乙的内容');
  const titles = (): Promise<string[]> => r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()).sort());

  // 第一次把写好的文件换到这个位置上时停住；放行之后让它失败（磁盘满）
  const dest = r.file('共同目标.jp');
  await r.app.evaluate((_electron, path) => {
    const fsp = process.mainModule!.require('node:fs/promises') as typeof import('node:fs/promises');
    const real = fsp.rename;
    const g = globalThis as unknown as { __go?: () => void };
    fsp.rename = (async (from: Parameters<typeof real>[0], to: Parameters<typeof real>[1]) => {
      if (to !== path || '__go' in g) return real(from, to);
      await new Promise<void>((go) => (g.__go = go));
      throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    }) as typeof real;
  }, dest);
  await r.queueSave(dest, dest, dest);
  await r.page.keyboard.press(`${MOD}+Shift+s`);
  await expect.poll(() => r.app.evaluate(() => '__go' in globalThis)).toBe(true);

  await second.keyboard.press(`${MOD}+Shift+s`);
  await expect(second.locator('.toast')).toContainText('另存为失败：这个文件正在打开或保存中');
  await expect(second.getByTestId('save-state')).toHaveClass(/dirty/);
  expect(await titles()).toEqual(['● 乙 — 日本', '● 甲 — 日本']);

  await r.app.evaluate(() => (globalThis as unknown as { __go: () => void }).__go());
  await expect(r.page.locator('.toast')).toContainText('另存为失败：磁盘空间不足');
  expect(existsSync(dest)).toBe(false);
  await second.keyboard.press(`${MOD}+Shift+s`);
  await expect(second.locator('.toast').last()).toContainText('已另存为');
  expect(await titles()).toEqual(['● 甲 — 日本', '共同目标 — 日本']);
});

test('一次打开两个文件（在访达里选中两个双击）：各用一个窗口输密码，谁也不顶掉谁', async () => {
  r = await launch();
  const fileA = r.file('甲.jp');
  const fileB = r.file('乙.jp');
  for (const [path, name] of [[fileA, '甲'], [fileB, '乙']] as const) {
    await createFile(r, path);
    await writeArticle(r, `${name}的文章`, `${name}的内容`);
    await save(r);
    await clickMenu(r, '文件', '关闭文件');
    await expect(r.page.getByTestId('welcome-open')).toBeVisible();
  }
  /** 相当于系统要求打开这些文件（macOS 的 open-file 事件）。 */
  const openFromSystem = (...paths: string[]): Promise<void> =>
    r.app.evaluate(({ app }, list) => {
      for (const p of list) app.emit('open-file', { preventDefault: () => undefined }, p);
    }, paths);
  const unlock = async (page: typeof r.page): Promise<void> => {
    await page.getByTestId('pw-input').fill(PW);
    await page.getByTestId('pw-submit').click();
    await expect(page.getByTestId('workspace')).toBeVisible();
  };

  const [second] = await Promise.all([r.app.waitForEvent('window'), openFromSystem(fileA, fileB)]);
  await expect.poll(() => windowCount(r)).toBe(2);
  await expect(r.page.getByTestId('dlg-open')).toContainText('甲');
  await expect(second.getByTestId('dlg-open')).toContainText('乙');

  // 同一个文件又被要求打开一次：还是原来那个密码框，不会再多开一个窗口；已经输了一半的密码也还在
  await r.page.getByTestId('pw-input').fill('输了一半');
  await openFromSystem(fileA);
  await r.page.waitForTimeout(300);
  expect(await windowCount(r)).toBe(2);
  await expect(r.page.getByTestId('dlg-open')).toContainText('甲');
  await expect(r.page.getByTestId('pw-input')).toHaveValue('输了一半');

  await unlock(r.page);
  await unlock(second);
  await expect(r.page.getByTestId('title-input')).toHaveValue('甲的文章');
  await expect(second.getByTestId('title-input')).toHaveValue('乙的文章');

  // 密码框被取消之后，这个窗口重新算空着：下一个要打开的文件就用它，不再新开窗口
  await r.app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('jp:event', 'command', 'closeFile');
  });
  await expect(r.page.getByTestId('welcome-open')).toBeVisible();
  await expect(second.getByTestId('welcome-open')).toBeVisible();
  await openFromSystem(fileB);
  await expect(r.page.getByTestId('dlg-open')).toContainText('乙'); // 排在前面的空窗口
  await r.page.keyboard.press('Escape');
  await expect(r.page.getByTestId('dlg-open')).toHaveCount(0);
  await r.page.waitForTimeout(200); // 等界面把“密码框关了”告诉主进程
  await openFromSystem(fileA);
  await expect(r.page.getByTestId('dlg-open')).toContainText('甲');
  await expect(second.getByTestId('dlg-open')).toHaveCount(0);
  expect(await windowCount(r)).toBe(2);
  await unlock(r.page);
  await expect(doc(r)).toHaveText('甲的内容');
});

test('“关闭文件”（⌘W）：有文件时回到欢迎页；已经在欢迎页时关掉窗口', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await clickMenu(r, '文件', '关闭文件');
  await expect(page.getByTestId('welcome-open')).toBeVisible();
  expect(await windowCount(r)).toBe(1);

  await clickMenu(r, '文件', '关闭文件');
  const proc = r.app.process();
  if (process.platform === 'darwin') await expect.poll(() => windowCount(r)).toBe(0);
  else await expect.poll(() => proc.exitCode !== null || proc.signalCode !== null).toBe(true);
});

test('一个窗口都没有时，菜单里的“使用说明”“关于”会自己开一个窗口来显示', async () => {
  test.skip(process.platform !== 'darwin', '其他平台上关掉最后一个窗口，程序就退出了');
  r = await launch();
  await clickWindowClose(r);
  await expect.poll(() => windowCount(r)).toBe(0);

  const opened = r.app.waitForEvent('window');
  await clickMenu(r, '帮助', '使用说明');
  const page = await opened;
  await expect(page.getByTestId('dlg-help')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dlg-help')).toHaveCount(0);

  // 已经有窗口了：就在这个窗口里显示，不再新开
  await clickMenu(r, '日本', '关于日本');
  await expect(page.getByTestId('dlg-about')).toBeVisible();
  expect(await windowCount(r)).toBe(1);
});

test('欢迎页的“最近打开”：可以移除条目；文件不见了会明确提示', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, 'x', 'y');
  await save(r);
  await r.close();

  r2 = await launch({ dir: r.dir });
  const p = r2.page;
  await expect(p.locator('.recent-item')).toHaveCount(1);
  const { rename } = await import('node:fs/promises');
  await rename(r.file(), r.file('改名了.jp'));
  await p.locator('.recent-item').click();
  await p.getByTestId('pw-input').fill(PW);
  await p.getByTestId('pw-submit').click();
  await expect(p.getByTestId('pw-error')).toContainText('文件不存在');
  await p.keyboard.press('Escape');
  await p.getByTitle('从列表中移除（不会删除文件）').click();
  await expect(p.locator('.recent-item')).toHaveCount(0);
});
