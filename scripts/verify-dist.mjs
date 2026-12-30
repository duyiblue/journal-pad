#!/usr/bin/env node
/**
 * 打包成品的冒烟验证。
 *
 * 端到端测试（npm run test:e2e）跑的是 out/ 里未打包的构建。这个脚本补上最后一段：
 * 经过 asar 打包、fuses、签名之后，dist/ 里那个真正交给人用的应用还能不能用。它会：
 *
 *   1. 生成一个用“正式强度”密钥派生（scrypt N = 2^18）加密的示例文件；
 *   2. 启动打包好的应用并让它打开这个文件：第一次打开先选界面语言（这里选英文，顺便确认英文那套文案在包里），
 *      然后错误的密码被拒绝，正确的密码能进去；
 *   3. 新建一篇文章、加粗、保存；粘贴一张 PNG 和一张 HEIC 照片（显示 HEIC 用的 JPEG 由 macOS 自己转），都显示得出来，再保存；写一条批注，保存；
 *      从一张聊天截图里认出两条消息（认字也由 macOS 自己做），插入，再撤销；确认自带的字体都在包里、读得进来；确认这期间整个进程树没有任何对外的网络连接；
 *   4. 退出后用独立的 Python 解密工具确认改动、批注和图片确实写进了文件（两张都是原图，一字节不差），且磁盘上没有明文（图片的字节也算）；
 *   5. 再启动一次：不再问语言，仍是英文界面；从“最近打开”进入，确认内容、格式和批注都在。
 *
 * 动手之前先核对成品的 Info.plist：应用名、标识、关联的文件扩展名都和配置一致。
 *
 * 用法：npm run dist && npm run test:dist
 *
 * 打包后的应用关掉了主进程的调试入口（fuse），所以这里只能通过 Chromium 的远程调试端口
 * 操作界面；要弹系统对话框的流程（新建文件、另存为、关闭时的询问）不在这里测，
 * 它们由端到端测试覆盖。目前只支持 macOS 的打包产物。
 */

import { chromium } from '@playwright/test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** 应用名（Electron 用 package.json 的 productName；.app 和可执行文件都叫这个名字）。 */
const PRODUCT = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).productName;
const PASSWORD = 'correct-horse-battery'; // 示例文件的密码（见 tests/unit/generate.test.ts）
const SEEDED = 25;
const TITLE = '成品验证';
const BODY = '这一段是在打包后的应用里写下的';
const LINE = '照片下面又写了一句';
const NOTE = '后来再看这张照片，想法变了';
/** 聊天截图上的两条消息：对方说的，我说的。 */
const CHAT = ['你明天几点到虹桥', '大概下午三点二十'];
/** 自带的字体（字体文件在应用里的那几款，见 src/renderer/src/styles/fonts.ts）。 */
const BUNDLED_FAMILIES = ['Noto Serif SC', 'Noto Sans SC', 'LXGW WenKai', 'Zhuque Fangsong', 'Tinos', 'Arimo', 'Source Code Pro'];

function step(message) {
  console.log(`  ✓ ${message}`);
}

function fail(message) {
  throw new Error(message);
}

function findApp() {
  if (process.platform !== 'darwin') fail('目前只支持验证 macOS 的打包产物');
  const dist = join(ROOT, 'dist');
  const dirs = existsSync(dist) ? readdirSync(dist).filter((n) => n.startsWith('mac')) : [];
  for (const d of dirs) {
    const bin = join(dist, d, `${PRODUCT}.app`, 'Contents', 'MacOS', PRODUCT);
    if (existsSync(bin)) return bin;
  }
  return fail('没有找到打包好的应用，请先运行 npm run dist');
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

async function waitFor(what, fn, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      /* 还没准备好 */
    }
    if (Date.now() > deadline) fail(`等待超时：${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

/** 启动打包好的应用，返回进程和已经连上的页面。 */
async function launch(bin, userData, args) {
  const port = await freePort();
  const env = { ...process.env, JOURNAL_PAD_USER_DATA: userData };
  for (const k of ['ELECTRON_RUN_AS_NODE', 'JOURNAL_PAD_TEST', 'JOURNAL_PAD_KDF_LOGN', 'ELECTRON_RENDERER_URL']) delete env[k];
  const proc = spawn(bin, [...args, `--remote-debugging-port=${port}`], { env, stdio: 'ignore' });
  const exited = new Promise((res) => proc.once('exit', (code, signal) => res({ code, signal })));
  try {
    await waitFor('应用启动', async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).ok);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const page = await waitFor('窗口出现', () => browser.contexts().flatMap((c) => c.pages())[0]);
    page.setDefaultTimeout(20_000);
    return { proc, exited, browser, page };
  } catch (err) {
    proc.kill('SIGKILL');
    throw err;
  }
}

/** 像用户按 ⌘Q 那样让应用自己退出；确认它是正常退出的。 */
async function quit(app) {
  await app.browser.close().catch(() => undefined);
  app.proc.kill('SIGTERM');
  const result = await Promise.race([app.exited, new Promise((r) => setTimeout(() => r(null), 15_000))]);
  if (result === null) {
    app.proc.kill('SIGKILL');
    fail('应用没有在 15 秒内退出');
  }
}

function externalSockets(pid) {
  const children = spawnSync('pgrep', ['-P', String(pid)]).stdout.toString().trim().split('\n').filter(Boolean);
  const out = spawnSync('lsof', ['-nP', '-a', '-i', '-p', [pid, ...children].join(',')]).stdout.toString();
  return out
    .split('\n')
    .slice(1)
    .filter((line) => line.trim() && !/127\.0\.0\.1|\[::1\]|localhost/.test(line));
}

async function filesUnder(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(p)));
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

/** 成品 Info.plist 里的应用名、标识、关联的扩展名，必须和 package.json、electron-builder.yml 一致。 */
function checkBundleInfo(bin) {
  const plist = join(dirname(bin), '..', 'Info.plist');
  const read = (key) => {
    const r = spawnSync('plutil', ['-extract', key, 'raw', '-o', '-', plist]);
    return r.status === 0 ? r.stdout.toString('utf8').trim() : null;
  };
  const yml = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8');
  const appId = /^appId:\s*(\S+)\s*$/m.exec(yml)?.[1];
  const ext = /^\s*- ext:\s*(\S+)\s*$/m.exec(yml)?.[1];
  for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
    if (read(key) !== PRODUCT) fail(`Info.plist 的 ${key} 是“${read(key)}”，应该是“${PRODUCT}”`);
  }
  if (!appId || read('CFBundleIdentifier') !== appId) fail(`Info.plist 的 CFBundleIdentifier 是 ${read('CFBundleIdentifier')}，应该是 ${appId}`);
  if (!ext || read('CFBundleDocumentTypes.0.CFBundleTypeExtensions.0') !== ext) {
    fail(`Info.plist 关联的扩展名是 ${read('CFBundleDocumentTypes.0.CFBundleTypeExtensions.0')}，应该是 ${ext}`);
  }
  step(`成品的名字（${PRODUCT}）、标识（${appId}）、关联的扩展名（.${ext}）与配置一致`);
  // 这个软件不自动更新：包里不应该有自动更新的配置。
  if (existsSync(join(dirname(bin), '..', 'Resources', 'app-update.yml'))) fail('包里出现了自动更新配置 app-update.yml');
}

async function unlock(page, password) {
  await page.getByTestId('pw-input').fill(password);
  await page.getByTestId('pw-submit').click();
}

/** 一张 width × height 的 PNG（渐变色，每一行都不一样，压缩之后的字节在别处不会碰巧出现）。 */
function makePng(width, height) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 位、RGB
  const rows = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) row.set([(x * 255) / width, (y * 255) / height, (x * y) % 251], 1 + x * 3);
    rows.push(row);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

async function main() {
  const bin = findApp();
  console.log(`验证打包成品：${bin}`);
  checkBundleInfo(bin);
  const tmp = await mkdtemp(join(tmpdir(), 'journal-pad-dist-'));
  const file = join(tmp, '成品验证.jp');
  const userData = join(tmp, 'userData');
  let app = null;
  try {
    // 1. 示例文件（正式强度的密钥派生）
    const gen = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', 'tests/unit/generate.test.ts'], {
      cwd: ROOT,
      env: { ...process.env, JOURNAL_PAD_GEN_OUT: file, JOURNAL_PAD_GEN_COUNT: String(SEEDED), JOURNAL_PAD_GEN_KDF: 'default' },
    });
    if (gen.status !== 0 || !existsSync(file)) fail(`生成示例文件失败：\n${gen.stdout}${gen.stderr}`);
    const before = await readFile(file);
    if (before[10] !== 18) fail(`示例文件的密钥派生强度不对（log2 N = ${before[10]}）`);
    step(`生成示例文件：${SEEDED} 篇文章，scrypt N = 2^18`);

    // 2. 第一次打开：先选语言（双击文件启动的那个密码框等选完再出来），再试错误密码 / 正确密码
    app = await launch(bin, userData, [file]);
    let { page } = app;
    await page.getByTestId('language-picker').waitFor();
    const pickerText = await page.getByTestId('language-picker').innerText();
    if (!pickerText.includes('请选择界面语言') || !pickerText.includes('Choose your language')) fail('语言选择页上应该两种语言都有');
    if (await page.getByTestId('dlg-open').count()) fail('还没选语言，密码框就出来了');
    await page.getByTestId('pick-language-en').click();
    await page.getByTestId('dlg-open').waitFor();
    if (!(await page.getByTestId('dlg-open').innerText()).includes('Enter Password')) fail('选了英文，密码框却不是英文');
    step('第一次打开先选界面语言；选英文之后，密码框是英文的');
    await unlock(page, 'not-the-password');
    await page.getByTestId('pw-error').waitFor();
    if (await page.getByTestId('workspace').count()) fail('错误的密码竟然打开了文件');
    const t0 = Date.now();
    await unlock(page, PASSWORD);
    await page.getByTestId('workspace').waitFor();
    step(`错误密码被拒绝；正确密码解锁成功（${Date.now() - t0} ms）`);
    await waitFor('文章列表', async () => (await page.getByTestId('nav-all').innerText()).includes(String(SEEDED)));

    // 3. 新建、加粗、保存
    await page.getByTestId('new-article').click();
    const title = page.getByTestId('title-input');
    // 等新文章显示出来（标题框是空的、焦点在里面）再输入：在那之前，屏幕上仍然是原来那一篇，
    // 这时打的字是算它的（见 docs/ARCHITECTURE.md 第 4 节“切换文章”）。
    await waitFor('新文章显示出来', () => title.evaluate((el) => el === document.activeElement && el.value === ''));
    await title.fill(TITLE);
    await title.press('Enter');
    await page.keyboard.type(BODY); // 回车的同时焦点已经进了正文
    await waitFor('正文写进去了', async () => (await page.locator('.page-body .jp-doc').innerText()).trim() === BODY);
    if ((await title.inputValue()) !== TITLE) fail('标题没有填上');
    await page.keyboard.press('Meta+a');
    await page.keyboard.press('Meta+b');
    await page.locator('.page-body .jp-doc strong').waitFor();
    await waitFor('出现未保存标记', async () => /dirty/.test((await page.getByTestId('save-state').getAttribute('class')) ?? ''));
    if (!(await readFile(file)).equals(before)) fail('还没有按保存，文件却已经变了');
    await page.keyboard.press('Meta+s');
    await waitFor('保存完成', async () => !/dirty/.test((await page.getByTestId('save-state').getAttribute('class')) ?? ''));
    step('新建文章、加粗、⌘S 保存（保存之前文件一个字节都没变）');

    // 图片：粘贴一张 PNG、一张 HEIC 照片（和粘贴截图、复制来的图片走同一条路）。页面要显示得出来：
    // blob: 网址没有被页面的安全策略挡住；显示 HEIC 用的 JPEG 由打包后的主进程交给 macOS 去转，这张不大，像素大小不变。
    const png = makePng(320, 200);
    const pngPath = join(tmp, 'photo.png');
    const heicPath = join(tmp, 'IMG_0001.HEIC');
    await writeFile(pngPath, png);
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', pngPath, '--out', heicPath], { stdio: 'ignore' });
    const pasteFile = (bytes, name, type) =>
      page.locator('.page-body .jp-doc').evaluate(
        (el, { b64, name, type }) => {
          const data = new DataTransfer();
          data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type }));
          el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        },
        { b64: bytes.toString('base64'), name, type },
      );
    const shownSizes = () =>
      page.locator('.page-body .jp-doc .jp-image img').evaluateAll((imgs) => imgs.map((img) => (img.src.startsWith('blob:') && img.complete ? `${img.naturalWidth}x${img.naturalHeight}` : '')));
    await page.keyboard.press('Meta+ArrowDown');
    await pasteFile(png, 'photo.png', 'image/png');
    await waitFor('粘贴的 PNG 显示出来', async () => (await shownSizes()).join() === '320x200');
    const heic = await readFile(heicPath);
    await pasteFile(heic, 'IMG_0001.HEIC', 'image/heic');
    await waitFor('粘贴的 HEIC 照片转好、显示出来', async () => (await shownSizes()).join() === '320x200,320x200');
    await page.keyboard.press('Meta+s');
    await waitFor('保存完成', async () => !/dirty/.test((await page.getByTestId('save-state').getAttribute('class')) ?? ''));
    step('粘贴一张 PNG、一张 HEIC 照片：都显示得出来，保存');

    // 图片存进去以后，再保存不会碰它们：新文件从旧文件克隆来（创建时间跟着旧文件），图片区一个字节都不变。
    const withImages = await readFile(file);
    const imageArea = (raw) => raw.subarray(80, 80 + raw.readUInt32BE(76) * 65536); // 见 docs/FILE_FORMAT.md
    const { birthtimeMs } = await stat(file);
    if (imageArea(withImages).length === 0) fail('图片没有写进文件的图片区');
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type(LINE);
    await page.keyboard.press('Meta+s');
    await waitFor('又保存了一次', async () => !(await readFile(file)).equals(withImages));
    await waitFor('保存完成', async () => !/dirty/.test((await page.getByTestId('save-state').getAttribute('class')) ?? ''));
    if (!imageArea(await readFile(file)).equals(imageArea(withImages))) fail('只改了文字，文件里的图片却动了');
    if ((await stat(file)).birthtimeMs !== birthtimeMs) fail('保存时没有用上克隆，图片又重新写了一遍');
    step('又写了一句再保存：文件里的图片原封不动，没有重写');

    // 批注：选中刚写的那一句，点工具栏上的按钮，写在它下面
    const withoutNote = await readFile(file);
    await page.keyboard.press('Shift+Meta+ArrowLeft');
    await page.getByTestId('tb-annotate').click();
    await page.getByTestId('note-input').waitFor();
    await page.keyboard.type(NOTE);
    await page.keyboard.press('Escape');
    await waitFor('批注写在那句话下面', async () => (await page.locator('.jp-noted').innerText()) === LINE && (await page.getByTestId('note-text').innerText()) === NOTE);
    await page.keyboard.press('Meta+s');
    await waitFor('批注存进文件', async () => !(await readFile(file)).equals(withoutNote));
    await waitFor('保存完成', async () => !/dirty/.test((await page.getByTestId('save-state').getAttribute('class')) ?? ''));
    step('选中一句话，写一条批注，保存');

    // 从聊天截图里认出一段聊天记录：截图在页面里现画，认字由打包后的主进程交给 macOS 去做（放在查网络连接之前：认字也不许碰网络）
    await page.keyboard.press('Meta+ArrowDown');
    await page.getByTestId('tb-chat').click();
    await page.getByTestId('chat-from-shot').click();
    await page.getByTestId('shot-file').evaluate(async (input, [them, me]) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1170;
      canvas.height = 700;
      const g = canvas.getContext('2d');
      g.fillStyle = '#ededed';
      g.fillRect(0, 0, 1170, 700);
      g.font = '51px "PingFang SC"';
      const bubble = (text, y, right, color) => {
        const width = 72 + g.measureText(text).width;
        const x = right ? 1170 - 174 - width : 174;
        g.fillStyle = color;
        g.beginPath();
        g.roundRect(x, y, width, 126, 15);
        g.fill();
        g.fillStyle = '#111';
        g.fillText(text, x + 36, y + 81);
      };
      bubble(them, 120, false, '#ffffff');
      bubble(me, 320, true, '#95ec69');
      const data = new DataTransfer();
      data.items.add(new File([await new Promise((done) => canvas.toBlob(done))], 'chat.png', { type: 'image/png' }));
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, CHAT);
    const read = () => page.getByTestId('shot-row').evaluateAll((rows) => rows.map((row) => `${row.dataset.side}:${row.querySelector('textarea').value}`));
    await waitFor('截图上的两条消息认出来', async () => (await read()).join() === `them:${CHAT[0]},me:${CHAT[1]}`);
    await page.getByTestId('shot-insert').click();
    await waitFor('认出来的消息放进正文', async () => (await page.locator('.page-body .jp-doc .jp-bubble').allInnerTexts()).join() === CHAT.join());
    await page.keyboard.press('Meta+z');
    await waitFor('撤销以后没有了', async () => (await page.locator('.page-body .jp-doc .jp-bubble').count()) === 0);
    await page.keyboard.press('Meta+s');
    await waitFor('保存完成', async () => !/dirty/.test((await page.getByTestId('save-state').getAttribute('class')) ?? ''));
    step('从一张聊天截图里认出两条消息、各是谁说的，插入正文，一步撤销');

    // 自带字体：每一款都读得进来（放在查网络连接之前：读字体也不许碰网络）；许可文件带在成品里
    const faces = await page.evaluate(
      (families) => Promise.all(families.map(async (family) => (await document.fonts.load(`16px "${family}"`, '永A')).map((face) => face.status))),
      BUNDLED_FAMILIES,
    );
    BUNDLED_FAMILIES.forEach((family, i) => {
      if (!faces[i].length || faces[i].some((status) => status !== 'loaded')) fail(`自带字体 ${family} 没有读进来（${faces[i].join('、') || '应用里没有它'}）`);
    });
    if (!existsSync(join(dirname(bin), '..', 'Resources', 'FONT-LICENSES.txt'))) fail('成品里没有带上字体的许可文件 FONT-LICENSES.txt');
    step(`自带的 ${BUNDLED_FAMILIES.length} 款字体都读得进来，许可文件带在成品里`);

    const external = externalSockets(app.proc.pid);
    if (external.length) fail(`发现对外的网络连接：\n${external.join('\n')}`);
    const blocked = await page.evaluate(() => fetch('https://example.com/').then(() => 'reached', () => 'blocked'));
    if (blocked !== 'blocked') fail('页面竟然能发出网络请求');
    step('没有任何对外的网络连接，页面发不出请求');

    await quit(app);
    app = null;

    // 4. 文件内容与明文检查
    const after = await readFile(file);
    if (after.equals(before)) fail('保存之后文件没有变化');
    if (after.length % 65536 !== 0 || after[10] !== 18) fail('保存后的文件长度或密钥派生参数不对');
    // config.json 里会有文件路径（含文件名“成品验证”），所以标题那几个字只在文件本体里检查。
    const secrets = [BODY, LINE, NOTE, ...CHAT, PASSWORD, '日记', '今天起得很早'].map((text) => Buffer.from(text));
    // 图片也是内容：它压缩之后的那段字节不能原样出现在磁盘上
    const idat = png.subarray(png.indexOf('IDAT') + 4, png.indexOf('IDAT') + 4 + 48);
    secrets.push(idat, heic.subarray(-48));
    const others = await filesUnder(userData);
    for (const p of [file, ...others]) {
      const raw = await readFile(p);
      for (const secret of p === file ? [Buffer.from(TITLE), ...secrets] : secrets) {
        if (raw.includes(secret)) fail(`磁盘上出现了明文：${p}`);
      }
    }
    step(`文件和应用数据目录（${others.length} 个文件）里都没有明文`);

    const py = spawnSync('python3', ['-c', 'import cryptography']);
    if (py.status !== 0) {
      console.log('  - 跳过 Python 交叉验证（没有 python3 或 cryptography 包）');
    } else {
      const json = execFileSync('python3', [join(ROOT, 'tools', 'decrypt.py'), file, '--json', '-'], {
        env: { ...process.env, JOURNAL_PAD_PASSWORD: PASSWORD },
        maxBuffer: 64 * 1024 * 1024,
      }).toString();
      const data = JSON.parse(json);
      const written = data.articles.find((a) => a.title === TITLE);
      if (data.articles.length !== SEEDED + 1 || !written) {
        const untitled = data.articles.filter((a) => !a.title).length;
        fail(`解密出来的文章数量不对（${data.articles.length} 篇，应为 ${SEEDED + 1}；其中没有标题的 ${untitled} 篇），或者找不到刚写的那一篇（${written ? '找到了' : '没找到'}）`);
      }
      if (!JSON.stringify(written).includes(BODY) || !JSON.stringify(written).includes('bold')) fail('刚写的内容或格式没有写进文件');
      if (written.notes?.length !== 1 || written.notes[0].text !== NOTE || written.notes[0].passage?.quote !== LINE) fail(`批注没有原样写进文件：${JSON.stringify(written.notes)}`);
      const exported = join(tmp, 'images');
      await mkdir(exported);
      execFileSync('python3', [join(ROOT, 'tools', 'decrypt.py'), file, '--images', exported], { env: { ...process.env, JOURNAL_PAD_PASSWORD: PASSWORD }, stdio: 'ignore' });
      const names = (await readdir(exported)).sort();
      const pngs = names.filter((n) => n.endsWith('.png'));
      const heics = names.filter((n) => n.endsWith('.heic'));
      if (names.length !== 2 || pngs.length !== 1 || heics.length !== 1) fail(`导出的图片不对：${names.join('、') || '一张都没有'}`);
      if (!(await readFile(join(exported, pngs[0]))).equals(png)) fail('导出的 PNG 和粘贴进去的不是同一份字节');
      if (!(await readFile(join(exported, heics[0]))).equals(heic)) fail('导出的 HEIC 和粘贴进去的不是同一份字节');
      step(`独立的 Python 工具解密成功：${data.articles.length} 篇，刚写的那一篇内容、格式和批注都在；两张图片都在，都是原图，一字节不差`);
    }

    // 5. 再次启动：不再问语言；从“最近打开”进入
    app = await launch(bin, userData, []);
    page = app.page;
    await page.getByTestId('welcome-new').waitFor();
    if (await page.getByTestId('language-picker').count()) fail('已经选过语言，重新打开又问了一次');
    if (!(await page.getByTestId('welcome-new').innerText()).includes('New File')) fail('重新打开后不是上次选的英文界面');
    // 日期、时间输入框这些 Chromium 自己画的控件，按启动参数 --lang 的语言显示（启动时按配置定）
    const chromiumLang = await page.evaluate(() => navigator.language);
    if (chromiumLang !== 'en-US') fail(`重新打开后 Chromium 的语言是 ${chromiumLang}，应该是 en-US`);
    await page.locator('.recent-item').first().click();
    await page.getByTestId('dlg-open').waitFor();
    await unlock(page, PASSWORD);
    await page.getByTestId('workspace').waitFor();
    await page.getByTestId('search-input').fill(BODY);
    await page.getByTestId('article-row').first().click();
    await waitFor('重新打开后看到刚写的文章', async () => (await page.locator('.page-body .jp-doc strong').innerText()) === BODY);
    if ((await page.getByTestId('note-text').innerText()) !== NOTE) fail('重新打开后批注不对');
    if (await page.getByTestId('dlg-recovery').count()) fail('正常退出之后不应该出现“恢复”提示');
    step('重新启动：记得英文界面，不再问语言；从“最近打开”进入，内容、格式和批注都在，没有多余的恢复提示');
    await quit(app);
    app = null;

    console.log('打包成品验证通过。');
  } finally {
    if (app) app.proc.kill('SIGKILL');
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(`\n打包成品验证失败：${err?.message ?? err}`);
  process.exit(1);
});
