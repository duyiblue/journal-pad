/**
 * 走一遍主要界面并截图（输出到 test-shots/）。既是冒烟测试，也用来生成文档里的配图：
 * 英文界面那一遍（tour-en-*）是 README 和 docs/images/ 里的图，中文界面那一遍（tour-*）是 docs/zh-CN/images/ 里的图。
 */
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { addTag, answerPrompt, createFile, doc, DOC_END, dragOver, drawChatShot, generateFile, launch, MOD, openFile, save, spot, writeArticle, writePng, type Running } from './helpers';

let r: Running;
test.afterEach(async () => {
  await r?.cleanup();
});

/**
 * 引用：在 citing 这篇的末尾另起一段，引用 cited 那篇里的 passage 这段话，显示成“标题和日期”；
 * 截两张图——引号菜单开着的样子（name-5-citation），和点了引用、跳到原文之后的样子（name-6-cited）。
 */
async function citationShots(name: string, cited: string, passage: string, citing: string, sentence: string, label: string): Promise<void> {
  const { page } = r;
  const row = (title: string) => page.getByTestId('article-row').filter({ hasText: title });
  await row(cited).click();
  await expect(page.getByTestId('title-input')).toHaveValue(cited);
  // 选中要引的那段话：在它开头点一下，再按着 Shift 一个字一个字选过去（这段话可能折成两行，不好用鼠标拖）
  const at = await spot(r, passage);
  await page.mouse.click(at.left - 1.5, at.y);
  for (let i = 0; i < passage.length; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.getByTestId('tb-cite').click();
  await page.getByTestId('cite-copy').click();
  // “已复制引用…”的提示条：看到了就关掉，别留在后面的截图里
  await page.locator('.toast .icon-btn').click();
  await expect(page.locator('.toast')).toHaveCount(0);

  await row(citing).click();
  await expect(page.getByTestId('title-input')).toHaveValue(citing);
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter'); // 在空的列表项上再按一次回车：退出列表，另起一段
  await page.keyboard.type(sentence);
  await page.getByTestId('tb-cite').click();
  await page.getByTestId('cite-paste').click();
  await page.getByTestId('tb-cite').click();
  await page.getByTestId('cite-show-both').click();
  await expect(doc(r).locator('.jp-cite')).toHaveText([label]);
  // 等刚才这几下改动交给了后台、状态栏写上“有未保存的修改”再截图：截下来的是稳定之后的样子
  await expect(page.getByTestId('save-state')).toHaveClass(/dirty/);
  await page.mouse.move(700, 640);
  await r.shot(`${name}-5-citation`);
  await page.keyboard.press('Escape');

  await doc(r).locator('.jp-cite').click();
  await expect(page.getByTestId('title-input')).toHaveValue(cited);
  await expect(doc(r).locator('.jp-cited')).toHaveText(passage);
  await expect(page.getByTestId('cite-back')).toBeVisible();
  await page.mouse.move(700, 640);
  await r.shot(`${name}-6-cited`);
}

/** 接下来打的字换一种颜色、底色（mark-name 是菜单里那一格的名字，例如 highlight-yellow；default 是默认的那格）。 */
async function color(cell: string): Promise<void> {
  await r.page.getByTestId('tb-color').click();
  await r.page.getByTestId(cell).click();
}

/** 一张画出来的照片：傍晚的天空、太阳、海、沙滩。 */
function sunset(width: number, height: number): (x: number, y: number) => [number, number, number] {
  const mix = (a: number[], b: number[], t: number): [number, number, number] => [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as [number, number, number];
  return (x, y) => {
    const v = y / height;
    const sun = Math.hypot(x - width * 0.7, y - height * 0.5) < width * 0.06;
    if (v < 0.56) return sun ? [255, 236, 190] : mix([118, 160, 214], [247, 196, 150], v / 0.56);
    if (v < 0.8) {
      const glint = Math.abs(x - width * 0.7) < width * 0.05 * (1 - (v - 0.56) * 2) && Math.sin(x / 3 + y * 1.7) > 0.3;
      return glint ? [250, 214, 170] : mix([46, 96, 140], [70, 130, 160], (v - 0.56) / 0.24 + 0.08 * Math.sin(x / 9 + y));
    }
    return mix([226, 206, 166], [206, 182, 140], (v - 0.8) / 0.2 + 0.04 * Math.sin(x * y));
  };
}

/**
 * 图片和表格：新写一篇，放一张带题注的照片和一个带标题行的表格，截一张图（name-8-figures）。
 * words：标题、开头一句、照片的题注、表格（第一行是标题行）、表格的题注、末尾一句。
 */
async function figureShots(name: string, words: { title: string; lead: string; photo: string; table: string[][]; tableCaption: string; tail: string }): Promise<void> {
  const { page } = r;
  // 上一步留下的“返回”条关掉，免得出现在这张图里
  await page.getByTestId('cite-dismiss').click();
  await expect(page.getByTestId('cite-trail')).toHaveCount(0);
  await writeArticle(r, words.title, words.lead);
  const path = join(r.dir, 'sunset.png');
  await writePng(path, 400, 225, sunset(400, 225));
  await r.queueImages([path]);
  await page.getByTestId('tb-image').click();
  await expect(doc(r).locator('.jp-image img')).toHaveAttribute('src', /^blob:/);
  await doc(r).locator('.jp-image').click();
  await doc(r).locator('figcaption').click();
  await page.keyboard.type(words.photo);
  await doc(r).locator('p').last().click();
  await page.getByTestId('tb-table').click();
  await page.getByTestId(`grid-${words.table.length}-${words.table[0]!.length}`).click();
  for (const [i, row] of words.table.entries()) {
    for (const [j, cell] of row.entries()) {
      await page.keyboard.type(cell);
      if (i < words.table.length - 1 || j < row.length - 1) await page.keyboard.press('Tab');
    }
  }
  // 光标还在表格里：它的题注露着“添加题注”，点一下就能写
  await doc(r).locator('figcaption').nth(1).click();
  await page.keyboard.type(words.tableCaption);
  await doc(r).locator('p').last().click();
  await page.keyboard.type(words.tail);
  await expect(doc(r).locator('figcaption')).toHaveText([words.photo, words.tableCaption]);
  await save(r);
  // 从头看起：标题、开头那句、图片、表格都在一屏里；鼠标离开表格之后，它左上角的小方块要过一会儿才完全隐去
  await page.locator('.editor-scroll').evaluate((el) => (el.scrollTop = 0));
  await page.mouse.move(700, 760);
  await page.waitForTimeout(300);
  await r.shot(`${name}-8-figures`);
}

/**
 * 聊天记录：新写一篇，放一段带题注的聊天记录，截一张图（name-9-chat）。
 * words：标题、开头一句、对方的名字、一条条消息（“<”对方说的，“>”我说的）、题注、末尾一句。
 * 文章的日子定在 12 月 12 日，第一条、第三条消息标上那天的时间。
 */
async function chatShots(name: string, words: { title: string; lead: string; who: string; lines: string[]; caption: string; tail: string }): Promise<void> {
  const { page } = r;
  await writeArticle(r, words.title, words.lead);
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-12-12T22:40');
  await page.keyboard.press('Escape');
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.getByTestId('tb-chat').click();
  // 面板上排着一来一回两条，正好是开头两条；再排上后面的
  for (const line of words.lines.slice(2)) await page.getByTestId(line.startsWith('>') ? 'chat-add-me' : 'chat-add-them').click();
  await page.getByTestId('chat-insert').click();
  await page.keyboard.type(words.who);
  for (const line of words.lines) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(line.slice(1));
  }
  for (const [index, clock] of [[0, '18:32'], [2, '18:41']] as const) {
    await doc(r).locator('.jp-bubble').nth(index).click();
    await page.getByTestId('tb-chat').click();
    await page.getByTestId('chat-editTime').click();
    await page.getByTestId('chat-time').fill(clock);
    await page.keyboard.press('Enter');
  }
  await expect(doc(r).locator('.jp-chat-time')).toHaveCount(2);
  await doc(r).locator('figcaption').click();
  await page.keyboard.type(words.caption);
  await doc(r).locator('p').last().click();
  await page.keyboard.type(words.tail);
  await expect(doc(r).locator('.jp-bubble')).toHaveText(words.lines.map((line) => line.slice(1)));
  await save(r);
  await page.locator('.editor-scroll').evaluate((el) => (el.scrollTop = 0));
  await page.mouse.move(700, 760);
  await page.waitForTimeout(300);
  await r.shot(`${name}-9-chat`);
}

/** 从截图识别聊天记录：把 items（见 drawChatShot）画成一张截图，认出来，停在对照着核对的地方截一张图（name-12-chat-shot），再关掉。 */
async function shotDialog(name: string, who: string, items: string[], stop: string): Promise<void> {
  const { page } = r;
  await page.getByTestId('tb-chat').click();
  await page.getByTestId('chat-from-shot').click();
  await page.getByTestId('shot-file').setInputFiles(await drawChatShot(r, `${name}.png`, who, items));
  await expect(page.getByTestId('shot-name')).toHaveValue(who);
  await page.getByTestId('shot-day').fill('2026-12-13');
  await page.getByTestId('shot-row').filter({ hasText: stop }).locator('textarea').click();
  await expect(page.getByTestId('shot-mark')).toBeInViewport();
  await page.mouse.move(700, 790);
  await page.waitForTimeout(300);
  await r.shot(`${name}-12-chat-shot`);
  await r.queueAnswer(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('dlg-chat-shot')).toHaveCount(0);
}

/**
 * 批注：回到 title 那篇，在末尾添一段 more；隔几年回来写三条批注（时钟拨到那几天）：两条批 passage，一条批整篇。截一张图（name-10-notes）。
 */
async function noteShots(name: string, words: { title: string; more: string; passage: string; notes: [when: string, text: string][]; whole: [when: string, text: string] }): Promise<void> {
  const { page } = r;
  await page.getByTestId('article-row').filter({ hasText: words.title }).click();
  await expect(page.getByTestId('title-input')).toHaveValue(words.title);
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.press('Enter');
  await page.keyboard.type(words.more);
  const input = page.getByTestId('note-input');
  for (const [when, text] of words.notes) {
    await page.clock.setFixedTime(new Date(when));
    await dragOver(r, words.passage);
    await page.getByTestId('tb-annotate').click();
    await expect(input).toBeFocused();
    await page.keyboard.type(text);
    await page.keyboard.press('Escape');
  }
  await page.clock.setFixedTime(new Date(words.whole[0]));
  await page.getByTestId('tb-annotate').click();
  await expect(input).toBeFocused();
  await page.keyboard.type(words.whole[1]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('note')).toHaveCount(3);
  await save(r);
  await page.locator('.editor-scroll').evaluate((el) => (el.scrollTop = 0));
  await page.getByTestId('note').first().hover();
  await page.waitForTimeout(300);
  await r.shot(`${name}-10-notes`);
}

/**
 * 被引用：再写几篇，各引用 title 那篇一处（text 里的“※”），然后打开它的被引列表，截一张图（name-11-cited-by）。
 */
async function citedByShots(name: string, title: string, entries: [title: string, day: string, text: string][]): Promise<void> {
  const { page } = r;
  const open = async (): Promise<void> => {
    await page.getByTestId('article-row').filter({ has: page.locator('.row-title-text', { hasText: title }) }).click();
    await expect(page.getByTestId('title-input')).toHaveValue(title);
  };
  await open();
  await page.keyboard.press(`${MOD}+Shift+k`);
  await page.locator('.toast .icon-btn').click();
  for (const [heading, day, text] of entries) {
    await writeArticle(r, heading, '');
    const [before, after] = text.split('※') as [string, string];
    await page.keyboard.insertText(before);
    await page.keyboard.press(`${MOD}+k`);
    await page.keyboard.insertText(after);
    await page.getByTestId('meta-inherent').click();
    await page.getByTestId('inherent-input').fill(`${day}T21:00`);
    await page.keyboard.press('Escape');
  }
  await save(r);
  await open();
  await page.getByTestId('cited-pill').click();
  await expect(page.getByTestId('cited-row')).toHaveCount(entries.length + 1); // 前面“引用”那一步已经引过一处
  await page.mouse.move(700, 780);
  await page.waitForTimeout(300);
  await r.shot(`${name}-11-cited-by`);
}

test('界面巡览', async () => {
  r = await launch();
  await createFile(r);
  const { page } = r;

  await writeArticle(r, '关于选择', '很多时候，我们以为自己在做选择，其实只是在给已经做出的决定找理由。');
  await addTag(r, '价值观');
  await page.getByTestId('meta-star-1').click();
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-11-20T23:10');
  await page.keyboard.press('Escape');
  await page.getByTestId('add-category').click();
  await answerPrompt(r, '随感');
  await page.getByTestId('meta-category').selectOption({ label: '随感' });

  await writeArticle(r, '周末去了海边', '');
  await page.getByTestId('meta-category').selectOption({ label: '日记' });
  await doc(r).click();
  await page.keyboard.type('风很大，海是灰蓝色的。沿着栈道走了很久，听了一下午的海浪，什么也没想。');
  await addTag(r, '旅游');
  await page.getByTestId('meta-star-3').click();
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-12-05T18:40');
  await page.keyboard.press('Escape');

  await writeArticle(r, '冬夜读书', '');
  await page.getByTestId('meta-category').selectOption({ label: '日记' });
  await doc(r).click();
  await page.keyboard.type('今天下了今年的第一场雪。');
  await page.keyboard.press('Enter');
  await page.keyboard.type('晚上泡了一壶茶，把那本拖了很久的书读完了。书里有一句话：');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-center').click();
  await color('highlight-yellow');
  await page.keyboard.type('人不是活一辈子，而是活那么几个瞬间。');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-justify').click();
  await color('highlight-default');
  await page.keyboard.type('明天要做的事：');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-ordered').click();
  await page.keyboard.type('给家里打电话');
  await page.keyboard.press('Enter');
  await color('textColor-red');
  await page.keyboard.type('把报告的第三章改完');
  await page.keyboard.press('Enter');
  await color('textColor-default');
  await page.keyboard.type('去图书馆还书');
  await addTag(r, '读书');
  await addTag(r, '生活');
  await page.getByTestId('meta-star-2').click();
  await save(r);
  await expect(doc(r).locator('em')).toHaveText('人不是活一辈子，而是活那么几个瞬间。');
  await expect(doc(r).locator('ol > li')).toHaveCount(3);
  await page.mouse.move(700, 600);
  await r.shot('tour-1-main');

  // 检索
  await page.getByTestId('search-input').fill('海');
  await expect(page.getByTestId('search-summary')).toContainText('找到 1 篇');
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('find-count')).toHaveText('1 / 2');
  await r.shot('tour-2-search');
  await page.getByTestId('find-close').click();
  await page.getByTestId('search-input').fill('');

  // 历史版本
  await page.getByTestId('article-row').filter({ hasText: '冬夜读书' }).click();
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.type('（周四前）');
  await save(r);
  await page.getByTestId('open-history').click();
  await expect(page.getByTestId('dlg-history').locator('.history-item')).toHaveCount(2);
  await r.shot('tour-3-history');
  await page.keyboard.press('Escape');

  // 深色模式
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(150);
  await r.shot('tour-4-dark');
  await page.emulateMedia({ colorScheme: 'light' });

  // 引用
  await citationShots('tour', '周末去了海边', '听了一下午的海浪', '冬夜读书', '下雪天这样安静，让我想起在海边的那个下午', '（《周末去了海边》，2026年12月5日）');

  // 图片和表格
  await figureShots('tour', {
    title: '海边的照片',
    lead: '翻到那个周末在海边拍的照片，挑了一张放在这里。',
    photo: '傍晚的海边',
    table: [
      ['时间', '地点', '天气'],
      ['上午', '栈道', '阴'],
      ['下午', '海边', '小雨'],
    ],
    tableCaption: '那天的行程',
    tail: '下次想挑一个晴天再去。',
  });

  // 聊天记录
  await chatShots('tour', {
    title: '和小林吃饭',
    lead: '晚上和小林去吃了那家新开的云南菜，把路上聊的几句留在这里。',
    who: '小林',
    lines: ['<到了吗？', '>还有两站，地铁上人特别多，信号也不好', '<不急，我先点菜。你想吃什么？', '>都行！要不来个汽锅鸡', '<好，再加一份米线'],
    caption: '出站之前',
    tail: '鸡汤很鲜，一直聊到店里打烊才走。',
  });
  if (process.platform === 'darwin') {
    await shotDialog(
      'tour',
      '小林',
      ['@昨天 18:32', '<到了吗？', '>还有两站，地铁上人特别多，信号也不好', '<不急，我先点菜。你想吃什么？', '@昨天 18:41', '>都行！要不来个汽锅鸡', '<😋', '<好，再加一份米线'],
      '还有两站',
    );
  }

  // 批注
  await noteShots('tour', {
    title: '周末去了海边',
    more: '小林说，以后每年都要来一次。我说好。',
    passage: '听了一下午的海浪',
    notes: [
      ['2027-12-05T22:10', '去年的今天。那时候以为只是普通的一个周末。'],
      ['2030-03-18T08:25', '又读到这里。已经想不起那天在烦什么了，只记得风。'],
    ],
    whole: ['2030-03-18T08:31', '写得很平静，可是每一句都在舍不得。后来真的每年都去了。'],
  });

  // 被引用
  await citedByShots('tour', '周末去了海边', [
    ['又去了海边', '2027-12-05', '和去年※不一样，今天一点风都没有。小林捡了一个贝壳，塞进我的口袋里。'],
    ['搬家', '2028-03-02', '从旧外套的口袋里掏出一个贝壳，想了半天是哪儿来的。翻以前写的，一直翻到最早的那次※，坐在一地的箱子中间看了很久。'],
    ['第三次去海边', '2028-12-07', '在车上把那年写的※念给小林听。念到“什么也没想”，她笑了一路。'],
    ['小林的婚礼', '2029-06-18', '轮到我说话的时候，我念了几句那天的日记※。她说，以后还是每年都要来。'],
    ['一个人去海边', '2029-12-05', '小林在外地，今年是一个人去的。沿着栈道走到头，在长椅上坐到天黑。那年写的是“什么也没想”※，今天是想了很多，然后都放下了。'],
  ]);
});

test('界面巡览（英文界面）', async () => {
  r = await launch({ language: 'en' });
  await createFile(r);
  const { page } = r;

  await writeArticle(r, 'On Choosing', 'Most of the time, when we think we are making a choice, we are only finding reasons for a decision already made.', 'Diary');
  await addTag(r, 'values');
  await page.getByTestId('meta-star-1').click();
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-11-20T23:10');
  await page.keyboard.press('Escape');
  await page.getByTestId('add-category').click();
  await answerPrompt(r, 'Thoughts');
  await page.getByTestId('meta-category').selectOption({ label: 'Thoughts' });

  await writeArticle(r, 'A Weekend by the Sea', '');
  await page.getByTestId('meta-category').selectOption({ label: 'Diary' });
  await doc(r).click();
  await page.keyboard.type(
    'The wind was strong and the sea was a grey blue. I walked along the boardwalk by the sea for a long time, listening to the waves all afternoon and thinking about nothing.',
  );
  await addTag(r, 'travel');
  await page.getByTestId('meta-star-3').click();
  await page.getByTestId('meta-inherent').click();
  await page.getByTestId('inherent-input').fill('2026-12-05T18:40');
  await page.keyboard.press('Escape');

  await writeArticle(r, 'Reading on a Winter Night', '');
  await page.getByTestId('meta-category').selectOption({ label: 'Diary' });
  await doc(r).click();
  await page.keyboard.type('The first snow of the year fell today.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('In the evening I made a pot of tea and finally finished the book I had put off for so long. There is a line in it:');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-center').click();
  await color('highlight-yellow');
  await page.keyboard.type('We don’t live a whole life so much as a handful of moments.');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-italic').click();
  await page.getByTestId('tb-align-justify').click();
  await color('highlight-default');
  await page.keyboard.type('Things to do tomorrow:');
  await page.keyboard.press('Enter');
  await page.getByTestId('tb-ordered').click();
  await page.keyboard.type('Call home');
  await page.keyboard.press('Enter');
  await color('textColor-red');
  await page.keyboard.type('Finish chapter three of the report');
  await page.keyboard.press('Enter');
  await color('textColor-default');
  await page.keyboard.type('Return the books to the library');
  await addTag(r, 'reading');
  await addTag(r, 'life');
  await page.getByTestId('meta-star-2').click();
  await save(r);
  await expect(doc(r).locator('em')).toHaveText('We don’t live a whole life so much as a handful of moments.');
  await expect(doc(r).locator('ol > li')).toHaveCount(3);
  await page.mouse.move(700, 600);
  await r.shot('tour-en-1-main');

  // 检索
  await page.getByTestId('search-input').fill('sea');
  await expect(page.getByTestId('search-summary')).toContainText('Found 1 entry, 2 matches in the text');
  await page.getByTestId('article-row').first().click();
  await expect(page.getByTestId('find-count')).toHaveText('1 / 2');
  await r.shot('tour-en-2-search');
  await page.getByTestId('find-close').click();
  await page.getByTestId('search-input').fill('');

  // 历史版本
  await page.getByTestId('article-row').filter({ hasText: 'Reading on a Winter Night' }).click();
  await doc(r).click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.type(' (before Thursday)');
  await save(r);
  await page.getByTestId('open-history').click();
  await expect(page.getByTestId('dlg-history').locator('.history-item')).toHaveCount(2);
  await r.shot('tour-en-3-history');
  await page.keyboard.press('Escape');

  // 深色模式
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(150);
  await r.shot('tour-en-4-dark');
  await page.emulateMedia({ colorScheme: 'light' });

  // 引用
  await citationShots(
    'tour-en',
    'A Weekend by the Sea',
    'listening to the waves all afternoon',
    'Reading on a Winter Night',
    'The quiet of a snowy day reminds me of that afternoon by the sea ',
    '(“A Weekend by the Sea”, Dec 5, 2026)',
  );

  // 图片和表格
  await figureShots('tour-en', {
    title: 'Photos from the Sea',
    lead: 'I went through the photos from that weekend by the sea and picked one for this entry.',
    photo: 'The sea at dusk',
    table: [
      ['Time', 'Place', 'Weather'],
      ['Morning', 'Boardwalk', 'Cloudy'],
      ['Afternoon', 'Beach', 'Light rain'],
    ],
    tableCaption: 'How the day went',
    tail: 'Next time I’ll pick a sunny day.',
  });

  // 聊天记录
  await chatShots('tour-en', {
    title: 'Dinner with Lin',
    lead: 'Lin and I finally tried the new Yunnan place tonight. Here is a bit of our chat from the way there.',
    who: 'Lin',
    lines: ['<Are you here yet?', '>Two more stops. The train is packed and I keep losing signal', '<No rush, I’ll order. What would you like?', '>Anything! Maybe the steam-pot chicken?', '<Sure, and some rice noodles'],
    caption: 'Just before my stop',
    tail: 'The broth was wonderful. We stayed until they closed.',
  });
  if (process.platform === 'darwin') {
    await shotDialog(
      'tour-en',
      'Lin',
      ['@Yesterday 6:32 PM', '<Are you here yet?', '>Two more stops. The train is packed and I keep losing signal', '<No rush, I’ll order. What would you like?', '@Yesterday 6:41 PM', '>Anything! Maybe the steam-pot chicken?', '<😋', '<Sure, and some rice noodles'],
      'Two more stops',
    );
  }

  // 批注
  await noteShots('tour-en', {
    title: 'A Weekend by the Sea',
    more: 'Lin said we should come back every year. I said yes.',
    passage: 'listening to the waves',
    notes: [
      ['2027-12-05T22:10', 'A year ago today. I thought it was just an ordinary weekend.'],
      ['2030-03-18T08:25', 'Here again. I can’t remember what was troubling me back then, only the wind.'],
    ],
    whole: ['2030-03-18T08:31', 'Such calm sentences, and every one of them is reluctant to leave. We did go back every year.'],
  });

  // 被引用
  await citedByShots('tour-en', 'A Weekend by the Sea', [
    ['Back at the Sea', '2027-12-05', 'Nothing like last year ※: no wind at all today. Lin picked up a shell and put it in my pocket.'],
    ['Moving', '2028-03-02', 'Found a shell in an old coat and couldn’t think where it came from. I read all the way back to the first time ※, sitting on the floor among the boxes.'],
    ['The Third Time', '2028-12-07', 'In the car I read what I wrote that year ※ to Lin. At “thinking about nothing” she laughed all the way.'],
    ['Lin’s Wedding', '2029-06-18', 'When it was my turn to speak, I read a few lines from that day ※. She said we should still come every year.'],
    ['By the Sea, Alone', '2029-12-05', 'Lin is away, so this year I went alone. Back then I wrote that I was thinking about nothing ※; today I thought about a great deal, and then let it go.'],
  ]);
});

for (const [language, name] of [['zh', 'tour'], ['en', 'tour-en']] as const) {
  // 统计页要有一大批文章才看得出样子：用生成的示例文件
  test(`界面巡览：整个文件的字数统计（${language}）`, async () => {
    r = await launch({ language });
    const { page } = r;
    await openFile(r, generateFile(r, 3000, language));
    await page.getByTestId('list-foot').click();
    await expect(page.getByTestId('stats-longest').locator('button')).toHaveCount(5);
    await page.locator('[data-day][data-level="4"]').nth(20).hover();
    await r.shot(`${name}-7-stats`);
  });
}
