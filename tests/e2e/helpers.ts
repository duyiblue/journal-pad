import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

export const ROOT = resolve(__dirname, '..', '..');
/** 截图放在 Playwright 不会自动清理的目录里。 */
export const SHOTS = join(ROOT, 'test-shots');
export const PW = 'correct-horse-battery';
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
/** 把光标移到正文末尾的按键（macOS 上 End 键只滚动、不移动光标）。 */
export const DOC_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

export interface Running {
  app: ElectronApplication;
  page: Page;
  /** 这次测试专用的临时目录（文件和应用数据都放在里面）。 */
  dir: string;
  userData: string;
  file: (name?: string) => string;
  /** 之后弹出的“保存到…”对话框依次选中这些路径。 */
  queueSave: (...paths: (string | null)[]) => Promise<void>;
  queueOpen: (...paths: (string | null)[]) => Promise<void>;
  /** 之后弹出的“插入图片”对话框依次选中这些文件（每次可以选好几个；空数组是取消）。 */
  queueImages: (...choices: string[][]) => Promise<void>;
  /** 之后弹出的“图片另存为”对话框依次选中这些路径。 */
  queueImageSave: (...paths: (string | null)[]) => Promise<void>;
  /** 到目前为止界面要求弹出过的右键菜单（测试模式下并不真的弹出）：每一项的名字、能不能点、点了发什么命令。 */
  menus: () => Promise<{ label: string; enabled: boolean; checked?: boolean; command?: string }[][]>;
  /** 到目前为止要系统打开过的网址（测试模式下并不真的打开）。 */
  opened: () => Promise<string[]>;
  /** 之后弹出的消息框依次点这些按钮（下标）。 */
  queueAnswer: (...buttons: number[]) => Promise<void>;
  /** 到目前为止弹出过的消息框。 */
  shownMessages: () => Promise<{ message: string; detail?: string; buttons: string[] }[]>;
  /** 打开后，没有预先排好答案的消息框、“插入图片”对话框会一直“开着”，直到用 queueAnswer / queueImages 给出答案（模拟用户还没点）。 */
  holdMessages: (on: boolean) => Promise<void>;
  shot: (name: string) => Promise<void>;
  close: () => Promise<void>;
  /** 模拟崩溃：直接杀掉整个进程，不给任何善后的机会。 */
  kill: () => Promise<void>;
  cleanup: () => Promise<void>;
}

export async function newTempDir(): Promise<string> {
  // 取真实路径（macOS 上临时目录是个符号链接）：程序里显示和记录的路径总是解开符号链接之后的。
  return realpath(await mkdtemp(join(tmpdir(), 'journal-pad-e2e-')));
}

/**
 * 启动应用。language：这台“电脑”上已经选好的界面语言——默认中文（别的测试都按中文界面写）；
 * null 表示第一次打开、还没选过（会先出现语言选择页）。应用数据目录里已经有配置时（同一个 dir 再启动一次）不去动它。
 * root：软件放在哪个文件夹里，默认就是项目本身。
 */
export async function launch(opts: { dir?: string; args?: string[]; language?: 'zh' | 'en' | null; root?: string } = {}): Promise<Running> {
  const dir = opts.dir ?? (await newTempDir());
  const userData = join(dir, 'userData');
  const language = opts.language === undefined ? 'zh' : opts.language;
  if (language && !existsSync(join(userData, 'config.json'))) {
    await mkdir(userData, { recursive: true });
    await writeFile(join(userData, 'config.json'), JSON.stringify({ language }));
  }
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE') env[k] = v;
  Object.assign(env, { JOURNAL_PAD_TEST: '1', JOURNAL_PAD_USER_DATA: userData, JOURNAL_PAD_KDF_LOGN: '10' });

  const app = await electron.launch({ args: ['.', ...(opts.args ?? [])], cwd: opts.root ?? ROOT, env });
  const proc = app.process();
  const exited = (): boolean => proc.exitCode !== null || proc.signalCode !== null;
  const page = await app.firstWindow();
  await page.waitForSelector('.welcome, .workspace, .modal', { timeout: 20_000 });

  const push = (key: 'savePaths' | 'openPaths' | 'messageResponses' | 'imagePaths' | 'imageSavePaths') =>
    async (...values: unknown[]): Promise<void> => {
      await app.evaluate(
        (_electron, arg) => {
          const hooks = (globalThis as unknown as { __journalPadTest: Record<string, unknown[]> }).__journalPadTest;
          hooks[arg.key]!.push(...arg.values);
        },
        { key, values },
      );
    };

  return {
    app,
    page,
    dir,
    userData,
    file: (name = '日记.jp') => join(dir, name),
    queueSave: push('savePaths') as Running['queueSave'],
    queueOpen: push('openPaths') as Running['queueOpen'],
    queueImages: push('imagePaths') as Running['queueImages'],
    queueImageSave: push('imageSavePaths') as Running['queueImageSave'],
    menus: () => app.evaluate(() => (globalThis as unknown as { __journalPadTest: { menus: never } }).__journalPadTest.menus),
    opened: () => app.evaluate(() => (globalThis as unknown as { __journalPadTest: { opened: string[] } }).__journalPadTest.opened),
    queueAnswer: push('messageResponses') as Running['queueAnswer'],
    shownMessages: () =>
      app.evaluate(() => (globalThis as unknown as { __journalPadTest: { shown: Running extends never ? never : { message: string; detail?: string; buttons: string[] }[] } }).__journalPadTest.shown),
    holdMessages: (on) =>
      app.evaluate((_electron, value) => {
        (globalThis as unknown as { __journalPadTest: { holdWhenEmpty: boolean } }).__journalPadTest.holdWhenEmpty = value;
      }, on),
    shot: async (name) => {
      await mkdir(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `${name}.png`) });
    },
    close: async () => {
      await app.close().catch(() => undefined);
    },
    kill: async () => {
      if (exited()) return;
      const gone = new Promise<void>((res) => proc.once('exit', () => res()));
      proc.kill('SIGKILL');
      await gone;
    },
    cleanup: async () => {
      if (!exited()) {
        // 测试结束时窗口里常有没保存的内容：预先回答“不保存”，否则程序会一直等用户做决定。
        await push('messageResponses')(1, 1, 1).catch(() => undefined);
        await Promise.race([app.close().catch(() => undefined), new Promise((res) => setTimeout(res, 6000))]);
        if (!exited()) proc.kill('SIGKILL');
      }
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

/**
 * 写一张 PNG 图片：width × height，每个像素的颜色由 paint(x, y) 给出（[r, g, b]，0–255）。返回写进去的字节。
 */
export async function writePng(path: string, width: number, height: number, paint: (x: number, y: number) => [number, number, number]): Promise<Buffer> {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) raw.set(paint(x, y), row + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // 每个分量 8 位
  head[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  await writeFile(path, png);
  return png;
}

/** 从欢迎页新建一个文件并进入工作区。 */
export async function createFile(r: Running, path = r.file(), password = PW): Promise<void> {
  await r.queueSave(path);
  await r.page.getByTestId('welcome-new').click();
  await r.page.getByTestId('pw-input').fill(password);
  await r.page.getByTestId('pw-again').fill(password);
  await r.page.getByTestId('pw-ack').check();
  await r.page.getByTestId('pw-submit').click();
  await expect(r.page.getByTestId('workspace')).toBeVisible();
}

/** 从欢迎页打开一个已有文件。 */
export async function openFile(r: Running, path = r.file(), password = PW): Promise<void> {
  await r.queueOpen(path);
  await r.page.getByTestId('welcome-open').click();
  await r.page.getByTestId('pw-input').fill(password);
  await r.page.getByTestId('pw-submit').click();
}

/** 生成一个有 count 篇文章的示例文件（分布在过去二十年里），返回它的路径。见 tests/unit/generate.test.ts。 */
export function generateFile(r: Running, count: number, language: 'zh' | 'en' = 'zh'): string {
  const path = r.file('big.jp');
  execFileSync('npx', ['vitest', 'run', 'tests/unit/generate.test.ts'], {
    cwd: ROOT,
    env: { ...process.env, JOURNAL_PAD_GEN_OUT: path, JOURNAL_PAD_GEN_COUNT: String(count), JOURNAL_PAD_GEN_LANG: language },
    stdio: 'ignore',
  });
  return path;
}

/** 新建一篇文章（必要时先建第一个类别），并填好标题和正文。 */
export async function writeArticle(r: Running, title: string, body: string, firstCategory = '日记'): Promise<void> {
  const { page } = r;
  await page.getByTestId('new-article').click();
  const prompt = page.getByTestId('prompt-input');
  if (await prompt.isVisible().catch(() => false)) {
    await prompt.fill(firstCategory);
    await page.getByTestId('prompt-ok').click();
  }
  const titleInput = page.getByTestId('title-input');
  await expect(titleInput).toBeFocused();
  await titleInput.fill(title);
  await titleInput.press('Enter');
  await expect(page.locator('.jp-doc')).toBeFocused();
  if (body) await page.keyboard.type(body);
}

export const doc = (r: Running) => r.page.locator('.page-body .jp-doc');

/** 正文里某段文字在屏幕上的位置：头、尾（各往里收一点，落点才稳）和这一行的半高处。 */
export async function spot(run: Running, needle: string): Promise<{ left: number; right: number; mid: number; y: number }> {
  const box = await doc(run).evaluate((el, text) => {
    for (const p of el.querySelectorAll('p')) {
      const at = (p.textContent ?? '').indexOf(text);
      if (at < 0) continue;
      // 一段里格式不同的文字分在几个文本节点里：按“第几个字符”找到头尾各在哪个节点。
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let seen = 0;
      let started = false;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (!started && at < seen + length) {
          range.setStart(node, at - seen);
          started = true;
        }
        if (started && at + text.length <= seen + length) {
          range.setEnd(node, at + text.length - seen);
          const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
          const first = rects[0]!;
          const last = rects[rects.length - 1]!;
          return { left: first.left, right: last.right, top: first.top, bottom: first.bottom };
        }
        seen += length;
      }
    }
    return null;
  }, needle);
  if (!box) throw new Error(`正文里没有“${needle}”`);
  return { left: box.left + 1.5, right: box.right - 1.5, mid: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

/** 用鼠标从正文里一段文字的头拖到尾（选中它）。 */
export async function dragOver(run: Running, needle: string): Promise<void> {
  const { page } = run;
  const at = await spot(run, needle);
  await page.mouse.move(at.left, at.y);
  await page.mouse.down();
  await page.mouse.move(at.mid, at.y, { steps: 4 });
  await page.mouse.move(at.right, at.y, { steps: 4 });
  await page.mouse.up();
}

/** 用鼠标在正文里的一段文字中间点一下。 */
export async function clickOn(run: Running, needle: string): Promise<void> {
  const at = await spot(run, needle);
  await run.page.mouse.click(at.mid, at.y);
}

export async function save(r: Running): Promise<void> {
  await r.page.keyboard.press(`${MOD}+s`);
  await expect(r.page.getByTestId('save-state')).not.toHaveClass(/dirty/);
}

/** 相当于从菜单里点了某个命令。 */
export async function sendCommand(r: Running, command: string): Promise<void> {
  await r.app.evaluate(({ BrowserWindow }, cmd) => {
    BrowserWindow.getAllWindows()[0]!.webContents.send('jp:event', 'command', cmd);
  }, command);
}

/** 相当于点了窗口的关闭按钮。 */
export async function clickWindowClose(r: Running): Promise<void> {
  await r.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.close();
  });
}

export async function windowCount(r: Running): Promise<number> {
  return r.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
}

/** 在对话框（新建类别/标签等）的输入框里填名字并确认。 */
export async function answerPrompt(r: Running, value: string): Promise<void> {
  await r.page.getByTestId('prompt-input').fill(value);
  await r.page.getByTestId('prompt-ok').click();
  await expect(r.page.getByTestId('dlg-prompt')).toHaveCount(0);
}

/** 给当前文章加一个标签（不存在则新建）。 */
export async function addTag(r: Running, name: string): Promise<void> {
  const { page } = r;
  await page.getByTestId('meta-add-tag').click();
  await page.getByTestId('tag-input').fill(name);
  await page.getByTestId('tag-input').press('Enter');
  await expect(page.getByTestId('meta-tag').filter({ hasText: name })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('tag-menu')).toHaveCount(0);
}

/** 列表里各行的标题，按显示顺序。 */
export async function rowTitles(r: Running): Promise<string[]> {
  return r.page.getByTestId('article-row').locator('.row-title-text').allTextContents();
}

/** 菜单栏最上面一层的各项名字。 */
export async function menuLabels(r: Running): Promise<string[]> {
  return r.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => i.label));
}

/** 点击菜单栏里的某一项，例如 clickMenu(r, '窗口', '新建窗口')。 */
export async function clickMenu(r: Running, ...path: string[]): Promise<void> {
  await r.app.evaluate(({ Menu, BrowserWindow }, labels) => {
    let items = Menu.getApplicationMenu()!.items;
    let found: Electron.MenuItem | undefined;
    for (const label of labels) {
      found = items.find((i) => i.label === label);
      if (!found) throw new Error(`menu item not found: ${label}`);
      items = found.submenu?.items ?? [];
    }
    found!.click(undefined, BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0], undefined as never);
  }, path);
}
