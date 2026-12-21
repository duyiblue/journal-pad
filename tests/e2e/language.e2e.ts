import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { guessLang } from '../../src/shared/i18n';
import {
  clickMenu,
  clickWindowClose,
  createFile,
  doc,
  launch,
  menuLabels,
  MOD,
  PW,
  save,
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

/** 本机配置里记着的界面语言。 */
async function savedLanguage(run: Running): Promise<unknown> {
  try {
    return (JSON.parse(await readFile(join(run.userData, 'config.json'), 'utf8')) as { language?: unknown }).language ?? null;
  } catch {
    return null;
  }
}

/** Chromium 用的语言（决定日期、时间输入框的显示格式；启动时按配置里的语言定）。 */
async function chromiumLocale(run: Running): Promise<string> {
  return run.app.evaluate(({ app }) => app.getLocale());
}

async function windowTitle(run: Running): Promise<string> {
  return run.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle());
}

test('第一次打开先选语言：选英文之后，界面、菜单、窗口标题都是英文；记在本机，重新打开不再问', async () => {
  r = await launch({ language: null });
  const { page } = r;
  const picker = page.getByTestId('language-picker');
  await expect(picker).toBeVisible();
  // 两种语言都写着（还不知道用户看得懂哪一种）
  await expect(picker).toContainText('请选择界面语言');
  await expect(picker).toContainText('Choose your language');
  await expect(page.getByTestId('welcome-new')).toHaveCount(0);
  // 默认选中的是按系统语言猜的那一种：直接按回车就是它
  const guess = guessLang(await r.app.evaluate(({ app }) => app.getPreferredSystemLanguages()));
  await expect(page.getByTestId(`pick-language-${guess}`)).toBeFocused();
  await r.shot('40-language-picker');
  expect(await savedLanguage(r)).toBeNull();

  await page.getByTestId('pick-language-en').click();
  await expect(picker).toHaveCount(0);
  await expect(page.getByTestId('welcome-new')).toContainText('New File');
  await expect(page.getByTestId('welcome-open')).toContainText('Open File');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect(await menuLabels(r)).toEqual([...(process.platform === 'darwin' ? ['Journal Pad'] : []), 'File', 'Edit', 'Insert', 'Entry', 'Format', 'View', 'Window', 'Help']);
  expect(await windowTitle(r)).toBe('Journal Pad');
  await expect.poll(() => savedLanguage(r)).toBe('en');
  await r.shot('41-welcome-en');
  await r.close();

  r2 = await launch({ dir: r.dir, language: null });
  await expect(r2.page.getByTestId('welcome-new')).toContainText('New File');
  await expect(r2.page.getByTestId('language-picker')).toHaveCount(0);
  expect(await menuLabels(r2)).toContain('Entry');
  // Chromium 自己画的控件（日期、时间输入框）也按选定的语言来：启动时就定下了
  expect(await chromiumLocale(r2)).toBe('en-US');
  expect(await r2.page.evaluate(() => navigator.language)).toBe('en-US');
});

test('第一次打开时带着要打开的文件（双击文件启动）：先选语言，选完接着输入密码', async () => {
  r = await launch();
  await createFile(r);
  await writeArticle(r, '带着文件启动', '内容');
  await save(r);
  const file = r.file();
  await r.close();

  r2 = await launch({ language: null, args: [file] }); // 另一台“电脑”：全新的应用数据目录
  const { page } = r2;
  await expect(page.getByTestId('language-picker')).toBeVisible();
  await expect(page.getByTestId('dlg-open')).toHaveCount(0); // 密码框等选完语言再出来
  await page.getByTestId('pick-language-zh').click();
  await expect(page.getByTestId('dlg-open')).toBeVisible();
  await expect(page.getByTestId('dlg-open')).toContainText('输入密码');
  await page.getByTestId('pw-input').fill(PW);
  await page.getByTestId('pw-submit').click();
  await expect(page.getByTestId('workspace')).toBeVisible();
  await expect(page.getByTestId('article-row')).toHaveCount(1);
  await expect.poll(() => savedLanguage(r2!)).toBe('zh');
});

test('欢迎页上可以换语言', async () => {
  r = await launch();
  const { page } = r;
  await expect(page.getByTestId('welcome-new')).toContainText('新建文件');
  expect(await chromiumLocale(r)).toBe('zh-CN'); // 配置里是中文：日期输入框也按中文的格式
  await page.getByTestId('switch-language-en').click();
  await expect(page.getByTestId('welcome-new')).toContainText('New File');
  await expect(page.getByTestId('switch-language-zh')).toHaveText('中文');
  await expect.poll(() => savedLanguage(r)).toBe('en');
  expect(await menuLabels(r)).toContain('File');
  await page.getByTestId('switch-language-zh').click();
  await expect(page.getByTestId('welcome-new')).toContainText('新建文件');
  await expect.poll(() => savedLanguage(r)).toBe('zh');
});

test('写到一半从菜单换语言：界面立刻换过去，文章、未保存标记、撤销都不受影响；系统询问框也用新语言', async () => {
  r = await launch();
  const { page } = r;
  await createFile(r);
  await writeArticle(r, '标题', '正文');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await expect(page.getByTestId('save-state')).toContainText('有未保存的修改');

  await clickMenu(r, '视图', '语言（Language）', 'English');
  await expect(page.getByTestId('save-state')).toContainText('Unsaved ·');
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await expect(page.getByTestId('list-count')).toHaveText('1 entry');
  await expect(page.getByTestId('new-article')).toContainText('New Entry');
  await expect(page.getByTestId('nav-all')).toContainText('All Entries');
  await expect(page.getByTestId('word-count')).toHaveText('2 words');
  await expect(doc(r)).toHaveText('正文');
  await expect(page.getByTestId('title-input')).toHaveValue('标题');
  expect(await menuLabels(r)).toContain('Entry');
  expect(await windowTitle(r)).toMatch(/— Journal Pad$/);
  await expect.poll(() => savedLanguage(r)).toBe('en');
  await r.shot('42-workspace-en');

  // 换语言不是一步编辑：打几个字、来回换两次语言，撤销一次，撤掉的正是那几个字
  await page.waitForTimeout(700); // 和前面打的字分成两步撤销（连续输入 0.5 秒内算一步）
  await doc(r).click();
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  await expect(doc(r)).toHaveText('正文X');
  await clickMenu(r, 'View', 'Language (语言)', '中文');
  await clickMenu(r, '视图', '语言（Language）', 'English');
  await page.keyboard.press(`${MOD}+z`);
  await expect(doc(r)).toHaveText('正文');

  // 新文章的占位提示也换了；再换回中文，它跟着变
  await page.getByTestId('new-article').click();
  await expect(page.getByTestId('title-input')).toBeFocused();
  const placeholder = page.locator('.page-body .jp-doc p[data-placeholder]');
  await expect(placeholder).toHaveAttribute('data-placeholder', 'Start writing here…');
  await clickMenu(r, 'View', 'Language (语言)', '中文');
  await expect(placeholder).toHaveAttribute('data-placeholder', '在这里开始写…');
  await expect(page.getByTestId('new-article')).toContainText('新建文章');
  await clickMenu(r, '视图', '语言（Language）', 'English');

  // 主进程弹出的询问框（关窗口时“要保存吗”）也是英文
  await clickWindowClose(r); // 没有预先给答案：按“取消”算，窗口留着
  await expect
    .poll(async () => (await r.shownMessages()).at(-1)?.buttons)
    .toEqual(['Save', 'Don’t Save', 'Cancel']);
  expect((await r.shownMessages()).at(-1)?.message).toBe('Do you want to save the changes to “日记”?');
  await expect(page.getByTestId('workspace')).toBeVisible();
});
