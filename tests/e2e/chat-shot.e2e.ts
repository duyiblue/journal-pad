/**
 * 从聊天截图里取出聊天记录，在真实应用里：选图片、粘贴、拖进来，系统真的认字，对照着核对（改字、换人说、去掉、改截图的日期），
 * 插入、撤销、保存；连着截的两张接起来；截了整个窗口的、英文的；认不出来的、不是图片的；不要了先问一声。
 * 截图是测试现画的（helpers.ts 的 drawChatShot）。
 * 怎样分出一条条消息，各种情形见 tests/renderer/chat-shot.test.ts。
 */

import { expect, test, type Locator } from '@playwright/test';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { CHAT_CSS, chatHtml, clickMenu, createFile, doc, drawChatShot, drawPage, launch, save, writeArticle, type Running } from './helpers';

test.skip(process.platform !== 'darwin', '认图上的字用的是 macOS 自带的文字识别');

let r: Running;
test.beforeEach(async () => {
  r = await launch();
  await createFile(r);
});
test.afterEach(() => r.cleanup());

const dialog = (run: Running): Locator => run.page.getByTestId('dlg-chat-shot');
const rows = (run: Running): Locator => run.page.getByTestId('shot-row');

/** 核对的列表：“<”对方说的，“>”我说的，前面是标着的时间；存疑的后面有个“?!”，有表情的有个“☺”。 */
const listed = (run: Running): Promise<string[]> =>
  rows(run).evaluateAll((list) =>
    list.map((row) => {
      const time = row.querySelector<HTMLInputElement>('[data-testid="shot-time"]');
      const text = row.querySelector('textarea')!.value.replaceAll('\n', '⏎');
      const note = row.querySelector('[data-testid="shot-doubt"]')?.textContent;
      return `${time ? `[${time.value}] ` : ''}${row.getAttribute('data-side') === 'me' ? '>' : '<'}${text}${note ? (note.includes('表情') ? '☺' : '?!') : ''}`;
    }),
  );

/** 正文里的聊天记录：名字，一条条消息。 */
const inserted = (run: Running): Promise<string[]> =>
  doc(run).evaluate((el) =>
    [...el.querySelectorAll('[data-jp-chat-name], [data-jp-chat-message]')].map((m) => {
      const above = m.previousElementSibling;
      const side = m.getAttribute('data-side');
      return `${above?.matches('.jp-chat-time') ? `[${above.textContent}] ` : ''}${side ? (side === 'me' ? '>' : '<') : ''}${m.textContent}`;
    }),
  );

/** 把几个文件粘贴（拖）进对话框。 */
async function send(run: Running, event: 'paste' | 'drop', ...paths: string[]): Promise<void> {
  const files = await Promise.all(paths.map(async (p) => ({ name: p.split('/').pop()!, hex: (await readFile(p)).toString('hex') })));
  await dialog(run).evaluate(
    (el, { event, files }) => {
      const data = new DataTransfer();
      for (const { name, hex } of files) data.items.add(new File([new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16)))], name, { type: 'image/png' }));
      el.dispatchEvent(
        event === 'paste'
          ? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
          : new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }),
      );
    },
    { event, files },
  );
}

test('选一张截图：认出名字、谁说的、时间，对照着改好，插入正文；截图不存进文件，撤销一步就没了', async () => {
  const { page } = r;
  await writeArticle(r, '周末', '上面');
  const path = await drawChatShot(r, 'IMG_1.png', '林晓', [
    '@12月5日 晚上21:14',
    '<你明天几点到？',
    '>高铁下午 3:20 到虹桥，出站大概 3:40',
    '<😂',
    '>就这么定了=林晓：你明天几点到？',
    '@2025年3月1日 08:05',
    '<好，那我提前半小时出门，在出口等你。要是堵车我给你发消息，你先找个地方坐着',
  ]);

  await page.getByTestId('tb-chat').click();
  await page.getByTestId('chat-from-shot').click();
  await expect(page.getByTestId('shot-choose')).toBeFocused();
  const picking = page.waitForEvent('filechooser');
  await page.getByTestId('shot-choose').click();
  await (await picking).setFiles(path);
  await expect(page.getByTestId('shot-name')).toHaveValue('林晓');
  await page.getByTestId('shot-day').fill('2026-12-06');
  await expect
    .poll(async () => (await listed(r)).map((row) => row.replaceAll(' ', '')))
    .toEqual([
      '[2026-12-05T21:14]<你明天几点到？',
      '>高铁下午3:20到虹桥，出站大概3:40',
      '<☺',
      '>就这么定了',
      '>林晓：你明天几点到？?!',
      '[2025-03-01T08:05]<好，那我提前半小时出门，在出口等你。要是堵车我给你发消息，你先找个地方坐着',
    ]);
  // 截图的日期改了，没写年份的跟着变，写了年份的不变
  await page.getByTestId('shot-day').fill('2026-12-04');
  await expect.poll(async () => (await listed(r)).filter((row) => row.startsWith('[')).map((row) => row.slice(0, 18))).toEqual(['[2025-12-05T21:14]', '[2025-03-01T08:05]']);

  // 从第一条开始核对；到哪一条，左边就标出哪一条
  const mark = page.getByTestId('shot-mark');
  await rows(r).nth(0).locator('textarea').focus();
  const first = (await mark.boundingBox())!;
  await rows(r).nth(1).locator('textarea').focus();
  const second = (await mark.boundingBox())!;
  expect(second.x + second.width).toBeGreaterThan(first.x + first.width);
  expect(second.y).toBeGreaterThan(first.y);
  // 反过来，点左边截图上的一条，右边就到那一条
  await page.locator('.shot-spot').nth(3).click();
  await expect(rows(r).nth(3).locator('textarea')).toBeFocused();

  // 补上表情，去掉引用，换人说又换回来，撤销一次打的字，去掉一处时间
  const blank = rows(r).nth(2).locator('textarea');
  await expect(blank).toHaveAttribute('placeholder', '这条没认出字');
  await expect(page.getByTestId('shot-insert')).toHaveText('插入 5 条消息');
  await expect(rows(r).nth(2).getByTestId('shot-doubt')).toBeVisible();
  await blank.fill('哈哈');
  await expect(rows(r).nth(2).getByTestId('shot-doubt')).toHaveCount(0); // 补上了，就不用再提醒
  await expect(page.getByTestId('shot-insert')).toHaveText('插入 6 条消息');
  // 去掉的变灰、改不了，留在原处，还能放回来
  const quote = rows(r).nth(4);
  await quote.getByTestId('shot-remove').click();
  await expect(quote.locator('textarea')).toHaveAttribute('readonly');
  await expect(page.getByTestId('shot-insert')).toHaveText('插入 5 条消息');
  await quote.getByTitle('放回来').click();
  await expect(page.getByTestId('shot-insert')).toHaveText('插入 6 条消息');
  await quote.getByTestId('shot-remove').click();
  await rows(r).nth(3).getByTestId('shot-switch').click();
  await expect(rows(r).nth(3)).toHaveAttribute('data-side', 'them');
  await rows(r).nth(3).getByTestId('shot-switch').click();
  await rows(r).nth(1).locator('textarea').fill('下午三点二十到');
  await rows(r).nth(0).getByTestId('shot-time').fill('2026-12-05T21:15');
  await rows(r).nth(5).getByTestId('shot-time-remove').click();
  await expect(rows(r).nth(5).getByTestId('shot-time')).toHaveCount(0);
  await r.shot('chat-shot');

  await page.getByTestId('shot-insert').click();
  await expect(dialog(r)).toHaveCount(0);
  const chat = [
    '林晓',
    '[2026年12月5日 21:15] <你明天几点到？',
    '>下午三点二十到',
    '<哈哈',
    '>就这么定了',
    '<好，那我提前半小时出门，在出口等你。要是堵车我给你发消息，你先找个地方坐着',
  ];
  expect(await inserted(r)).toEqual(chat);
  await expect(doc(r)).toBeFocused();
  await page.keyboard.type('!');
  expect((await inserted(r)).at(-1)).toBe(`${chat.at(-1)}!`);

  await save(r);
  expect((await stat(r.file())).size).toBeLessThan((await stat(path)).size);

  await clickMenu(r, '编辑', '撤销'); // 刚才打的那个字
  await expect.poll(() => inserted(r)).toEqual(chat);
  await clickMenu(r, '编辑', '撤销');
  await expect.poll(() => inserted(r)).toEqual([]);
  await expect(doc(r)).toHaveText('上面');
});

test('连着截的两张：一张粘贴、一张拖进来，重复的只留一份；输入框里照常粘贴文字', async () => {
  const { page } = r;
  await writeArticle(r, '长对话', '');
  const talk = ['<你明天几点到虹桥', '>大概下午三点二十', '<那我提前半小时出门', '>别太早，外面冷', '<没事我在里面等', '>好的到了给你打电话'];
  const one = await drawChatShot(r, '截图 1.png', '林晓', talk.slice(0, 4));
  const two = await drawChatShot(r, '截图 2.png', '', talk.slice(2));
  await clickMenu(r, '插入', '从截图识别聊天记录…');
  await expect(dialog(r)).toBeVisible();
  await send(r, 'paste', one);
  await expect(rows(r)).toHaveCount(4);
  await expect(page.getByTestId('shot-day')).toHaveCount(0); // 一处时间都没有：不用问截图是哪天的

  // 正在改的字不会被后来加的截图冲掉
  await rows(r).nth(0).locator('textarea').fill('你明天几点到');
  await send(r, 'drop', two);
  await expect(rows(r)).toHaveCount(6);
  expect(await listed(r)).toEqual(['<你明天几点到', ...talk.slice(1)]);
  await expect(dialog(r)).toContainText('有 2 条和前面重复，只留了一份');
  await rows(r).nth(5).locator('textarea').focus();
  await expect(page.locator('.shot-picture').nth(1).getByTestId('shot-mark')).toBeInViewport();

  // 有文字的粘贴进输入框，不当成截图
  await rows(r)
    .nth(5)
    .locator('textarea')
    .evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', '一句话');
      data.items.add(new File([new Uint8Array(4)], 'word.png', { type: 'image/png' }));
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
  await expect(page.locator('.toast')).toHaveCount(0);
  await page.getByTestId('shot-insert').click();
  expect(await inserted(r)).toEqual(['林晓', '<你明天几点到', ...talk.slice(1)]);
});

test('截了整个窗口的：左边一列名单、窗口外面的阴影都不碍事；英文认得准', async () => {
  const { page } = r;
  await writeArticle(r, '窗口', '');
  const people = ['Alex', '妈妈', '读书会', '快递', '物业'].map((name, i) => `<div class="one ${i ? '' : 'on'}"><b></b><div>${name}<small>昨天 21:14</small></div></div>`).join('');
  const css = `html{height:560px}.win{position:absolute;inset:40px;display:flex;border-radius:10px;overflow:hidden;box-shadow:0 16px 40px #0008;font-size:14px}
    .list{width:200px;background:#fafafa}.one{display:flex;gap:8px;padding:10px}.on{background:#dedede}.one b{width:36px;height:36px;border-radius:4px;background:#597}.one small{display:block;color:#999}
    .chat{flex:1;background:#f5f5f5}.top{padding:14px 18px;font-weight:600;border-bottom:1px solid #e3e3e3}`;
  const items = ['@Yesterday 6:42 PM', '<Are you still coming on Friday?', ">Yes! I'll leave work at 5 and take the first train", '<Perfect, see you then'];
  const path = await drawPage(r, '窗口.png', 860, `<style>${CHAT_CSS}${css}</style><div class=win><div class=list>${people}</div><div class=chat><div class=top>Alex</div>${chatHtml(items)}</div></div>`);
  await clickMenu(r, '插入', '从截图识别聊天记录…');
  await page.getByTestId('shot-file').setInputFiles(path);
  await page.getByTestId('shot-day').fill('2026-12-29');
  await expect
    .poll(() => listed(r))
    .toEqual(['[2026-12-28T18:42] <Are you still coming on Friday?', ">Yes! I'll leave work at 5 and take the first train", '<Perfect, see you then']);
});

test('认不出来的说一声，对话框还开着；不要了先问，Esc 也一样；一次选两张，按文件名排先后', async () => {
  const { page } = r;
  await writeArticle(r, '空着', '上面');
  await clickMenu(r, '插入', '从截图识别聊天记录…');
  const broken = r.file('坏的.png');
  await writeFile(broken, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]));
  const text = r.file('不是图片.png');
  await writeFile(text, 'hello');
  const plain = await drawChatShot(r, '没有气泡.png', '今天天气很好', []);
  const file = page.getByTestId('shot-file');
  const toast = (words: string): Locator => page.locator('.toast', { hasText: words });
  await file.setInputFiles(broken);
  await expect(toast('“坏的.png”没有识别成')).toBeVisible();
  await file.setInputFiles(text);
  await expect(toast('“不是图片.png”没有识别成：不认识这种图片格式')).toBeVisible();
  await file.setInputFiles(plain);
  await expect(toast('“没有气泡.png”里没有认出聊天气泡')).toBeVisible();
  await expect(page.getByTestId('shot-choose')).toBeEnabled();
  // 什么都还没认出来：直接关
  await page.keyboard.press('Escape');
  await expect(dialog(r)).toHaveCount(0);

  await clickMenu(r, '插入', '从截图识别聊天记录…');
  const second = await drawChatShot(r, '截图 10.png', '', ['>后面说的这一句']);
  const first = await drawChatShot(r, '截图 9.png', '林晓', ['<前面说的这一句']);
  await file.setInputFiles([second, first]);
  await expect.poll(() => listed(r)).toEqual(['<前面说的这一句', '>后面说的这一句']);
  await r.queueAnswer(1);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await r.shownMessages()).at(-1)?.message).toBe('不要这段聊天记录了？');
  await expect(rows(r)).toHaveCount(2);
  await r.queueAnswer(0);
  await dialog(r).getByRole('button', { name: '取消' }).click();
  await expect(dialog(r)).toHaveCount(0);
  await expect(doc(r)).toHaveText('上面');
  await expect(doc(r)).toBeFocused();
});
