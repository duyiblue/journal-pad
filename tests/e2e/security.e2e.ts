import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { chmod, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { clickMenu, createFile, doc, launch, openFile, PW, save, sendCommand, windowCount, writeArticle, type Running } from './helpers';

let r: Running;
let r2: Running | undefined;
test.afterEach(async () => {
  await r2?.cleanup();
  r2 = undefined;
  await r?.cleanup();
});

const NEW_PW = 'a-much-longer-new-password';

test('新建文件时的密码要求', async () => {
  r = await launch();
  const { page } = r;
  await r.queueSave(r.file());
  await page.getByTestId('welcome-new').click();
  const submit = page.getByTestId('pw-submit');
  await page.getByTestId('pw-input').fill('12345');
  await page.getByTestId('pw-again').fill('12345');
  await page.getByTestId('pw-ack').check();
  await expect(submit).toBeDisabled(); // 太短
  await expect(page.getByTestId('dlg-create')).toContainText('密码至少需要 6 个字符');
  await page.getByTestId('pw-input').fill('long-enough-password');
  await expect(submit).toBeDisabled(); // 两次不一致
  await expect(page.getByTestId('dlg-create')).toContainText('两次输入的密码不一样');
  await page.getByTestId('pw-again').fill('long-enough-password');
  await page.getByTestId('pw-ack').uncheck();
  await expect(submit).toBeDisabled(); // 没有确认“已记牢”
  await page.getByTestId('pw-ack').check();
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByTestId('workspace')).toBeVisible();
});

test('修改密码：需要旧密码；之后旧密码失效', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  await writeArticle(r, '机密', '只有知道密码的人能看到。');
  await save(r);
  await page.keyboard.type('这句还没保存。');

  await sendCommand(r, 'changePassword');
  const dlg = page.getByTestId('dlg-change-pw');
  await expect(dlg).toBeVisible();
  await page.getByTestId('pw-old').fill('wrong-old-password');
  await page.getByTestId('pw-input').fill(NEW_PW);
  await page.getByTestId('pw-again').fill(NEW_PW);
  await page.getByTestId('pw-submit').click();
  await expect(page.getByTestId('pw-error')).toContainText('当前密码不正确');
  await page.getByTestId('pw-old').fill(PW);
  await page.getByTestId('pw-submit').click();
  await expect(dlg).toHaveCount(0);
  // 未保存的修改不受影响
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await expect(doc(r)).toHaveText('只有知道密码的人能看到。这句还没保存。');
  await save(r);
  await r.close();

  r2 = await launch({ dir: r.dir });
  await openFile(r2, r.file(), PW);
  await expect(r2.page.getByTestId('pw-error')).toContainText('密码不正确');
  await r2.page.getByTestId('pw-input').fill(NEW_PW);
  await r2.page.getByTestId('pw-submit').click();
  await expect(r2.page.getByTestId('workspace')).toBeVisible();
  await expect(doc(r2)).toHaveText('只有知道密码的人能看到。这句还没保存。');
});

test('修改密码时，旧密码加密的自动备份删不掉：密码照样改成，但照实说没删干净，不说“已清除”', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '机密', '第一天写的。');
  await save(r);
  await r.close();
  r2 = await launch({ dir: r.dir });
  await openFile(r2);
  const { page } = r2;
  await doc(r2).click();
  await page.keyboard.type('又写了一句。');
  await save(r2); // 这次打开后头一回覆盖保存：留下一份旧密码加密的备份
  const root = join(r.userData, 'backups');
  const dir = join(root, (await readdir(root))[0]!);
  expect((await readdir(dir)).length).toBe(1);

  await chmod(dir, 0o500); // 里面的文件删不掉
  try {
    await sendCommand(r2, 'changePassword');
    await page.getByTestId('pw-old').fill(PW);
    await page.getByTestId('pw-input').fill(NEW_PW);
    await page.getByTestId('pw-again').fill(NEW_PW);
    await page.getByTestId('pw-submit').click();
    await expect(page.getByTestId('dlg-change-pw')).toHaveCount(0);
    await expect.poll(async () => (await r2!.shownMessages()).map((m) => m.message)).toEqual(['密码已修改，但旧密码加密的自动备份没能全部删掉']);
    await expect(page.locator('.toast')).toHaveCount(0);
  } finally {
    await chmod(dir, 0o700);
  }
  expect((await readdir(dir)).length).toBe(1);
});

test('磁盘上不留任何明文：文件、恢复数据、配置、日志', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '绝密标题XYZZY', '绝密正文PLUGH，包含独特的标记。');
  await save(r);
  await r.page.keyboard.type('未保存的秘密FROBOZZ。');
  await r.page.waitForTimeout(3000);

  const secrets = ['XYZZY', 'PLUGH', 'FROBOZZ', '绝密', '独特的标记', PW];
  const scan = async (dir: string): Promise<string[]> => {
    const found: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile()) continue;
      const full = join(entry.parentPath, entry.name);
      // Chromium 自己的缓存目录里可能有二进制文件；统一按字节扫描
      const data = await readFile(full).catch(() => Buffer.alloc(0));
      for (const s of secrets) {
        if (data.includes(Buffer.from(s, 'utf8')) || data.includes(Buffer.from(s, 'utf16le'))) found.push(`${full}: ${s}`);
      }
    }
    return found;
  };
  expect(await scan(r.dir)).toEqual([]);
  const recovery = await readdir(join(r.userData, 'recovery'));
  expect(recovery.length).toBe(1);
});

test('完全离线：页面发不出网络请求，进程没有对外连接', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '离线', '内容');
  const { page } = r;

  const fetchResult = await page.evaluate(async () => {
    try {
      await fetch('https://example.com/');
      return 'reached';
    } catch (e) {
      return `blocked: ${(e as Error).name}`;
    }
  });
  expect(fetchResult).toMatch(/^blocked/);

  const imgResult = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const img = new Image();
        img.onload = () => resolve('loaded');
        img.onerror = () => resolve('blocked');
        img.src = 'https://example.com/pixel.png';
        setTimeout(() => resolve('timeout'), 3000);
      }),
  );
  expect(imgResult).toBe('blocked');

  // 主进程一侧：net 模块同样被拦截
  const mainResult = await r.app.evaluate(async ({ net }) => {
    try {
      const res = await net.fetch('https://example.com/');
      return `reached ${res.status}`;
    } catch (e) {
      return `blocked: ${(e as Error).message}`;
    }
  });
  expect(mainResult).toMatch(/^blocked/);

  // 整个进程树上没有任何非本机回环的网络套接字
  const pid = r.app.process().pid!;
  const pids = [String(pid), ...execFileSync('pgrep', ['-P', String(pid)]).toString().trim().split('\n').filter(Boolean)];
  let lsof = '';
  try {
    lsof = execFileSync('lsof', ['-nP', '-a', '-i', '-p', pids.join(',')]).toString();
  } catch (e) {
    lsof = (e as { stdout?: Buffer }).stdout?.toString() ?? ''; // 没有任何套接字时 lsof 以非零退出
  }
  const external = lsof
    .split('\n')
    .slice(1)
    .filter((line) => line.trim() && !/127\.0\.0\.1|\[::1\]|localhost/.test(line));
  expect(external).toEqual([]);
});

test('链接：只有网页和邮件地址才交给系统打开，绕过界面直接问主进程要也一样', async () => {
  r = await launch();
  const ask = (href: unknown) =>
    r.page.evaluate(async (arg) => {
      const bridge = (window as unknown as { journalPad: { invoke: (method: string, args: unknown[]) => Promise<{ ok: boolean }> } }).journalPad;
      return (await bridge.invoke('openLink', [arg])).ok;
    }, href);
  for (const href of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://nas/share', 'x-apple.systempreferences:', '日记', '', 42, null]) expect(await ask(href), String(href)).toBe(false);
  expect(await r.opened()).toEqual([]);
  for (const href of ['https://example.com/日记', 'mailto:me@example.com']) expect(await ask(href), href).toBe(true);
  expect(await r.opened()).toEqual(['https://example.com/%E6%97%A5%E8%AE%B0', 'mailto:me@example.com']);
});

test('同一个文件不会被两个窗口同时打开', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '唯一', '内容');
  await save(r);
  await clickMenu(r, '窗口', '新建窗口');
  await expect.poll(() => windowCount(r)).toBe(2);

  // 在第二个窗口里打开同一个文件：直接切回已经打开它的那个窗口，不再要求输入密码
  await r.queueOpen(r.file());
  await clickMenu(r, '文件', '打开文件…');
  await r.page.waitForTimeout(500);
  const windows = r.app.windows();
  expect(windows.length).toBe(2);
  for (const w of windows) await expect(w.getByTestId('dlg-open')).toHaveCount(0);
});
