/**
 * 导出成 PDF、纯文字：从菜单打开对话框，真的由 Chromium 排版、打印，再用 macOS 自带的 PDFKit 打开核对。
 * 纯文字的各种写法、导出哪几篇的规则见 tests/renderer/export.test.ts；加密本身见 tests/unit/encrypt-pdf.test.ts。
 */

import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { readPdf } from '../pdfkit';
import { addTag, clickMenu, createFile, doc, launch, openFile, PW, save, windowCount, writeArticle, writePng, type Running } from './helpers';

const onMac = process.platform === 'darwin';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

const dialog = () => r.page.getByTestId('dlg-export');
const pick = (what: 'scope' | 'format', key: string) => r.page.getByTestId(`export-${what}-${key}`).click();
const openDialog = async (): Promise<void> => {
  await clickMenu(r, '文件', '导出…');
  await expect(dialog()).toBeVisible();
};

/** 填好密码，存成 name，等它导出完。返回存到了哪儿。 */
async function finish(name: string, password = PW): Promise<string> {
  await r.queueSave(r.file(name));
  await r.page.getByTestId('export-password').fill(password);
  await r.page.getByTestId('export-password').press('Enter');
  await expect(dialog()).toHaveCount(0, { timeout: 30_000 });
  return r.file(name);
}

/** 直接问主进程要（和界面走的是同一条路）。 */
function call(method: string, ...args: unknown[]): Promise<any> {
  return r.page.evaluate(
    async ([name, list]) => {
      const reply = await (window as any).journalPad.invoke(name, list);
      if (!reply.ok) throw new Error(reply.error.message);
      return reply.value;
    },
    [method, args] as const,
  );
}

const text = (value: string, ...marks: object[]) => ({ type: 'text', text: value, ...(marks.length ? { marks } : {}) });
const p = (...content: object[]) => ({ type: 'paragraph', attrs: { textAlign: 'justify' }, content });
const figure = (body: object, caption: string) => ({ type: 'figure', attrs: { align: 'center', width: null }, content: [body, { type: 'caption', content: caption ? [text(caption)] : [] }] });

/** 两篇文章：一篇什么都有，一篇没有标题、引用着它。 */
async function seed(): Promise<void> {
  const category = (await call('addCategory', '日记')).created.id;
  const tag = (await call('addTag', '旅行')).created.id;
  const blue = await writePng(r.file('blue.png'), 2000, 1000, () => [20, 60, 220]);
  const src = await r.page.evaluate(async (data) => {
    const reply = await (window as any).journalPad.invoke('addImage', [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]);
    return reply.value.id;
  }, blue.toString('base64'));
  const cell = (type: string, value: string) => ({ type, attrs: { colspan: 1, rowspan: 1 }, content: [p(text(value))] });
  const said = (side: string, value: string, time: string | null = null) => ({ type: 'chatMessage', attrs: { side, time }, content: [text(value)] });
  const content = [
    figure({ type: 'image', attrs: { src, width: 2000, height: 1000 } }, '一片蓝'),
    p(text('听了一下午海浪。'), text('链接', { type: 'link', attrs: { href: 'https://example.com/海' } })),
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('贝壳'))] }] },
    figure({ type: 'table', attrs: { widths: null }, content: [{ type: 'tableRow', content: [cell('tableHeader', '几点'), cell('tableHeader', '做什么')] }] }, ''),
    figure({ type: 'chat', content: [{ type: 'chatName', content: [text('小林')] }, said('them', '到了吗', '2026-12-05T18:30:00'), said('me', '快了')] }, ''),
    p(text('回家。')),
  ];
  const sea = (await call('createArticle', { categoryId: category, title: '周末去了海边', inherent: '2026-12-05T21:30:00', tagIds: [tag], doc: { type: 'doc', content } })).articles[0].id;
  await call('setArticleMeta', sea, { stars: 2 });
  const at = '￼\n一片蓝\n'.length;
  const passage = { quote: '听了一下午海浪', before: '￼\n一片蓝\n', after: '。链接\n贝壳\n几点\n做什么\n小林\n到了吗\n快了', at };
  await call('updateArticle', sea, { notes: [{ id: 'n', text: '那时候真好。', createdAt: Date.UTC(2030, 2, 18), editedAt: Date.UTC(2030, 2, 18), passage }] });
  const cite = { type: 'citation', attrs: { target: sea, quote: null, before: '', after: '', show: 'title', paren: false } };
  await call('createArticle', { categoryId: category, title: '', inherent: '2026-12-08T08:00:00', doc: { type: 'doc', content: [p(text('想起'), cite)] } });
  await call('save');
  await r.page.reload();
  await expect(r.page.getByTestId('workspace')).toBeVisible();
}

test('PDF 默认加密，用这个文件的密码才打得开；里面什么都在，磁盘上别处不留一个字', async () => {
  r = await launch();
  await createFile(r);
  await seed();
  await openDialog();
  await expect(r.page.getByTestId('export-encrypt')).toBeChecked();
  await expect(r.page.getByTestId('export-ok')).toBeDisabled(); // 还没打密码
  await pick('scope', 'all');
  await expect(r.page.getByTestId('export-count')).toHaveText('2 篇，按列表里的顺序');
  const path = await finish('全部.pdf');
  await expect(r.page.locator('.toast').last()).toContainText('已导出 2 篇文章：全部.pdf');
  expect(await windowCount(r)).toBe(1); // 排版用的窗口关掉了
  await expect(r.page.getByTestId('save-state')).not.toHaveClass(/dirty/); // 导出不算修改

  const secrets = ['海浪', '周末去了海边', '小林', '那时候真好', PW];
  for (const entry of await readdir(r.dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const bytes = await readFile(join(entry.parentPath, entry.name)).catch(() => Buffer.alloc(0));
    for (const secret of secrets) for (const encoding of ['utf8', 'utf16le'] as const) expect(bytes.includes(Buffer.from(secret, encoding)), `${entry.name}：${secret}`).toBe(false);
  }
  if (!onMac) return;
  expect(readPdf(path, 'wrong-password')).toMatchObject({ locked: true, opened: false });
  const pdf = readPdf(path, PW, [[0, 0.02, 0.02]]);
  expect(pdf).toMatchObject({ locked: true, opened: true, title: '日记', outline: ['2026年12月8日', '周末去了海边'] });
  const words = pdf.text.replace(/\s/g, ''); // PDFKit 取字时，在哪儿断行、空格不一定
  for (const part of ['想起《周末去了海边》', '2026年12月5日周六21:30·类别：日记·标签：旅行·★★', '一片蓝', '听了一下午海浪。链接', '那时候真好。', '贝壳', '几点', '小林', '到了吗', '快了']) {
    expect(words, part).toContain(part);
  }
});

test('不加密的先看到警告，密码打对了才导出；深色界面里导出的也是白纸黑字', async () => {
  r = await launch();
  await createFile(r);
  await seed();
  await r.app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark';
  });
  await r.page.getByTestId('article-row').filter({ hasText: '周末去了海边' }).click();
  await openDialog();
  const note = r.page.getByTestId('export-note');
  await expect(note).not.toHaveClass(/warn/);
  await r.page.getByTestId('export-encrypt').uncheck();
  await expect(note).toHaveClass(/warn/);
  await expect(note).toContainText('没有加密');
  await r.queueSave(r.file('这一篇.pdf'));
  await r.page.getByTestId('export-password').fill('wrong-password');
  await r.page.getByTestId('export-ok').click();
  await expect(r.page.getByTestId('export-error')).toHaveText('密码不正确，请再试一次。');
  expect(existsSync(r.file('这一篇.pdf'))).toBe(false);
  await r.queueSave(); // 上面那个位置还排着：密码不对，没有走到选位置那一步
  await r.page.getByTestId('export-password').fill(PW);
  await r.page.getByTestId('export-ok').click();
  await expect(dialog()).toHaveCount(0, { timeout: 30_000 });

  const raw = (await readFile(r.file('这一篇.pdf'))).toString('latin1');
  expect(raw).toMatch(/\/Width 1600\n\/Height 800/); // 两千像素宽的图片，缩到纸上够清楚就行
  expect(raw).toContain('/URI (https://example.com/%E6%B5%B7)'); // 链接点得开
  if (!onMac) return;
  const pdf = readPdf(r.file('这一篇.pdf'), '', [[0, 0.02, 0.02], [0, 0.5, 0.3]]);
  expect(pdf).toMatchObject({ locked: false, title: '周末去了海边', outline: ['周末去了海边'], pages: 1 });
  expect(pdf.text).not.toContain('想起');
  const [paper, picture] = pdf.colors;
  expect(paper).toEqual([255, 255, 255]);
  expect(picture![2]).toBeGreaterThan(180);
  expect(picture![0]).toBeLessThan(80);
});

test('纯文本：筛出来的几篇，按列表里的顺序；不能加密，所以也有警告', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;
  for (const title of ['甲', '乙', '丙']) await writeArticle(r, title, `${title}的正文`);
  await addTag(r, '旅行');
  await page.getByTestId('article-row').filter({ hasText: '甲的正文' }).click();
  await addTag(r, '旅行');
  await openDialog();
  await expect(page.getByTestId('export-scope-list')).toHaveCount(0); // 没有在筛选：列表就是全部
  await expect(dialog()).toContainText('先在左侧栏点它');
  await page.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);

  await page.locator('.sidebar').getByText('旅行').click();
  await expect(page.getByTestId('article-row')).toHaveCount(2);
  await openDialog();
  await pick('scope', 'list');
  await expect(page.getByTestId('export-count')).toHaveText('2 篇，按列表里的顺序');
  await pick('format', 'txt');
  await expect(page.getByTestId('export-encrypt')).toBeDisabled();
  await expect(page.getByTestId('export-encrypt')).not.toBeChecked();
  await expect(page.getByTestId('export-note')).toContainText('没有加密');
  await finish('旅行');
  const file = (await readFile(r.file('旅行.txt'))).toString(); // 没写扩展名的，补上了
  expect(file.match(/^.的正文$/gm)).toEqual(['丙的正文', '甲的正文']);
  expect(file).toMatch(/^丙\n.+ · 类别：日记 · 标签：旅行\n\n丙的正文\n\n\n={40}\n\n\n甲\n/);
  expect(file.endsWith('甲的正文\n')).toBe(true);
});

test('没导出成的都说得清楚，对话框还能接着用：取消了、写不进去、排版的窗口半路没了', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '标题', '正文');
  await save(r);
  const { page } = r;
  await openDialog();
  await page.getByTestId('export-password').fill(PW);
  const ok = page.getByTestId('export-ok');
  await ok.click(); // 选位置时取消（没有排好答案就是取消）
  await expect(ok).toBeEnabled();
  await expect(page.getByTestId('export-error')).toHaveCount(0);
  await expect(page.getByTestId('export-password')).toHaveValue(PW);

  await r.queueSave(r.file('没有这个文件夹/a.pdf'));
  await ok.click();
  await expect(page.getByTestId('export-error')).toHaveText('文件或文件夹不存在');

  await r.app.evaluate(({ app }) => {
    app.once('web-contents-created', (_event, contents) => contents.once('did-finish-load', () => contents.forcefullyCrashRenderer()));
  });
  await r.queueSave(r.file('a.pdf'));
  await ok.click();
  await expect(page.getByTestId('export-error')).toHaveText('内部错误', { timeout: 30_000 });
  expect(existsSync(r.file('a.pdf'))).toBe(false);
  expect(await windowCount(r)).toBe(1);

  await finish('a.pdf');
  expect(existsSync(r.file('a.pdf'))).toBe(true);
  // 焦点回到了正文里。光标晚二十毫秒才回到原来的地方（编辑器自己这样做），等它一下，人不会这么快就打字
  await expect.poll(() => page.evaluate(() => getSelection()!.focusOffset)).toBe('正文'.length);
  await page.keyboard.type('接着写');
  await expect(doc(r)).toHaveText('正文接着写');
});

test('“图片另存为”、导出，选中的却是正开着的那个文件：不写，它原封不动', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '标题', '正文');
  await save(r);
  // 这个文件的名字以 .txt 结尾：导出的文字也撞得上它
  await clickMenu(r, '文件', '关闭文件');
  await expect(r.page.getByTestId('welcome-open')).toBeVisible();
  const path = r.file('日记.txt');
  await rename(r.file(), path);
  await openFile(r, path);
  await expect(r.page.getByTestId('workspace')).toBeVisible();
  const before = await readFile(path);

  const png = await writePng(r.file('a.png'), 2, 2, () => [0, 0, 0]);
  const id = await r.page.evaluate(async (data) => (await (window as any).journalPad.invoke('addImage', [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])).value.id, png.toString('base64'));
  await r.queueImageSave(path);
  await expect(call('saveImage', id)).rejects.toThrow('目标文件正在某个窗口里开着，不能覆盖');

  await openDialog();
  await pick('format', 'txt');
  await r.queueSave(path);
  await r.page.getByTestId('export-password').fill(PW);
  await r.page.getByTestId('export-ok').click();
  await expect(r.page.getByTestId('export-error')).toHaveText('目标文件正在某个窗口里开着，不能覆盖');
  expect((await readFile(path)).equals(before)).toBe(true);
});

test('导出到一半把窗口关了：不写出一份缺图片的', async () => {
  r = await launch();
  await createFile(r);
  await seed();
  // 排版的窗口先停在“图片都交完了，等字体”那一步
  await r.app.evaluate(({ app }) => {
    app.once('web-contents-created', (_event, contents) => {
      const run = contents.executeJavaScript.bind(contents);
      contents.executeJavaScript = async (code) => {
        if (code.startsWith('exportPage.ready')) await new Promise((go) => Object.assign(globalThis, { __go: go }));
        return run(code);
      };
    });
  });
  await openDialog();
  await r.queueSave(r.file('a.pdf'));
  await r.page.getByTestId('export-password').fill(PW);
  await r.page.getByTestId('export-ok').click();
  await expect(r.page.getByTestId('export-ok')).toHaveText('正在导出…');
  await expect.poll(() => r.app.evaluate(() => '__go' in globalThis)).toBe(true);
  await r.page.keyboard.press('Escape'); // 正在导出，对话框关不掉
  await expect(dialog()).toBeVisible();
  await r.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html'))!.close();
  });
  await expect.poll(() => windowCount(r)).toBe(1); // 只剩排版用的那个
  await r.app.evaluate(() => (globalThis as unknown as { __go: () => void }).__go());
  await expect.poll(() => windowCount(r)).toBe(0);
  await new Promise((done) => setTimeout(done, 300));
  expect(existsSync(r.file('a.pdf'))).toBe(false);
});

test('英文界面', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  await writeArticle(r, 'By the Sea', 'Quiet.', 'Diary');
  await clickMenu(r, 'File', 'Export…');
  await expect(dialog()).toContainText('Opening the PDF takes a password');
  await pick('format', 'txt');
  await expect(dialog()).toContainText('not encrypted');
  expect((await readFile(await finish('sea.txt'))).toString()).toMatch(/^By the Sea\n\w{3}, \w{3} \d+, \d{4} \d\d:\d\d · Category: Diary\n\nQuiet\.\n$/);
  await expect(r.page.locator('.toast').last()).toContainText('Exported 1 entry: sea.txt');
});
