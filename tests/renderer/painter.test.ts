/**
 * 格式刷（工具栏上的刷子，以及菜单里的“复制格式 / 粘贴格式”）。
 *
 * 这里测的是规则和状态：取下来的是什么、刷到哪儿、什么时候连对齐方式一起、刷子什么时候放下，
 * 以及它和“切换文章”“只读”“撤销”“同步给主进程”之间的关系。鼠标在真实页面里的手势见 tests/e2e/painter.e2e.ts。
 */

import { CellSelection } from '@tiptap/pm/tables';
import { afterEach, expect, it } from 'vitest';
import { DEFAULT_ALIGN } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, caretIn, rangeOf, select, selectFrom, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const J = DEFAULT_ALIGN;

/** 一段文字上的格式，写成好读的样子：“粗 斜 18 宋体”（顺序固定，和标记在文档里的先后无关）。没有格式是空字符串。 */
function marksOf(node: DocJson): string {
  const has = (type: string): boolean => (node.marks ?? []).some((mark) => mark.type === type);
  const style = ((node.marks ?? []).find((mark) => mark.type === 'textStyle')?.attrs ?? {}) as { fontSize?: number | null; fontFamily?: string | null };
  return [
    has('bold') ? '粗' : '',
    has('italic') ? '斜' : '',
    has('underline') ? '线' : '',
    has('strike') ? '删' : '',
    style.fontSize ? String(style.fontSize) : '',
    style.fontFamily ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** 每一段（列表里的也算）：[对齐方式, [文字, 格式], [文字, 格式]…]。 */
function shape(node: DocJson): unknown[][] {
  if (node.type === 'paragraph') {
    return [[node.attrs?.textAlign, ...(node.content ?? []).map((child) => [child.type === 'text' ? child.text : '↵', marksOf(child)])]];
  }
  return (node.content ?? []).flatMap(shape);
}

/** 拿着刷子用鼠标选中一段文字：按下、拖过去、松开。 */
function brushOver(r: Rig, needle: string): void {
  r.controller.painterPress();
  select(r, needle);
  r.controller.painterRelease();
}

/** 拿着刷子在某段文字里点一下。 */
function brushClick(r: Rig, needle: string, offset: number): void {
  r.controller.painterPress();
  caretIn(r, needle, offset);
  r.controller.painterRelease();
}

/**
 * 一篇两段的文章：第一段“样板文字”加粗、18 磅、居中；第二段“目标段落在这里”斜体、左对齐。
 */
async function sample(): Promise<{ r: Rig; a: string; stored: () => unknown[][] }> {
  const r = (rig = await bootRenderer());
  const { main, actions, controller } = r;
  await actions.newArticle();
  const a = r.current();
  typeText(controller, '样板文字');
  controller.editor.commands.splitBlock();
  typeText(controller, '目标段落在这里');
  select(r, '样板文字');
  controller.toggle('bold');
  controller.setFontSize(18);
  controller.setAlign('center');
  select(r, '目标段落在这里');
  controller.toggle('italic');
  controller.setAlign('left');
  await main.settle();
  const stored = (): unknown[][] => shape(main.vault.getDoc(a));
  expect(stored()).toEqual([
    ['center', ['样板文字', '粗 18']],
    ['left', ['目标段落在这里', '斜']],
  ]);
  return { r, a, stored };
}

it('复制格式、粘贴格式：刷过的文字和样板一模一样（原有的格式换掉，不是叠上去）；只选一段话的一部分时不带对齐方式；一步撤销', async () => {
  const { r, stored } = await sample();
  const { main, controller } = r;

  // 从样板里选两个字取格式（一段话的一部分：只取文字的格式），刷到目标中间的两个字上
  select(r, '板文');
  expect(controller.copyFormat()).toBe(true);
  select(r, '段落在');
  expect(controller.pasteFormat()).toBe('done');
  await main.settle();
  expect(stored()).toEqual([
    ['center', ['样板文字', '粗 18']],
    ['left', ['目标', '斜'], ['段落在', '粗 18'], ['这里', '斜']], // 斜体没有留下；对齐方式没动
  ]);
  // 选区还在原处，可以接着看、接着刷
  expect(controller.editor.state.selection.empty).toBe(false);

  controller.undo();
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标段落在这里', '斜']]);
  controller.redo();
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '斜'], ['段落在', '粗 18'], ['这里', '斜']]);

  // 取一次，可以粘贴很多次
  select(r, '这里');
  expect(controller.pasteFormat()).toBe('done');
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '斜'], ['段落在这里', '粗 18']]);

  // 已经是这个格式了：再刷一遍什么都不变，不占撤销的一步，也不算改动
  await r.actions.saveFile();
  await main.settle();
  expect(main.vault.isDirty).toBe(false);
  const calls = main.log.length;
  select(r, '落在这');
  expect(controller.pasteFormat()).toBe('done');
  await main.settle();
  expect(main.vault.isDirty).toBe(false);
  expect(main.log.length).toBe(calls); // 没有往主进程发任何东西
  controller.undo(); // 撤销的是上一次真正的修改（“这里”）
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '斜'], ['段落在', '粗 18'], ['这里', '斜']]);
  expect(main.reported).toEqual([]);
});

it('光标停在段落里、或者选中整段时，对齐方式一起取、一起刷；刷的时候也要涉及整段才改对齐', async () => {
  const { r, stored } = await sample();
  const { main, controller } = r;

  // 光标停在样板那一段里（没有选区）：文字格式和对齐方式都取
  caretIn(r, '样板文字', 2);
  controller.copyFormat();

  // 刷到目标的一部分上：只改文字，不改对齐
  select(r, '目标');
  controller.pasteFormat();
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '粗 18'], ['段落在这里', '斜']]);

  // 刷到整段上：对齐方式也过去了
  select(r, '目标段落在这里');
  controller.pasteFormat();
  await main.settle();
  expect(stored()[1]).toEqual(['center', ['目标段落在这里', '粗 18']]);
  controller.undo(); // 文字和对齐是同一步
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '粗 18'], ['段落在这里', '斜']]);

  // 反过来：选中目标整段取格式（选区里格式不一致时以第一个字为准），刷到“样板文字”整段上
  select(r, '目标段落在这里');
  controller.copyFormat();
  select(r, '样板文字');
  controller.pasteFormat();
  await main.settle();
  expect(stored()[0]).toEqual(['left', ['样板文字', '粗 18']]);

  // 选区跨了段：碰到的每一段都改对齐；文字只改选中的部分
  select(r, '段落在这里');
  controller.toggle('italic'); // 斜 → 不斜
  controller.setAlign('right');
  caretIn(r, '这里', 1);
  controller.copyFormat(); // 无格式 + 右对齐
  controller.editor.commands.setTextSelection({ from: rangeOf(r, '文字').from, to: rangeOf(r, '标段').to });
  controller.pasteFormat();
  await main.settle();
  expect(stored()).toEqual([
    ['right', ['样板', '粗 18'], ['文字', '']],
    ['right', ['目标段落在这里', '']],
  ]);

  // 全选之后粘贴：每一段都刷到
  select(r, '样板');
  controller.copyFormat(); // 一部分：只有文字的格式
  controller.editor.commands.selectAll();
  controller.pasteFormat();
  await main.settle();
  expect(stored()).toEqual([
    ['right', ['样板文字', '粗 18']],
    ['right', ['目标段落在这里', '粗 18']],
  ]);
  expect(main.reported).toEqual([]);
});

/** 一段：对齐方式，和几截 [文字, 格式]。格式是 marksOf 写成的样子里的“粗”“斜”“18”。 */
const para = (textAlign: string, ...runs: [string, string][]): DocJson => ({
  type: 'paragraph',
  attrs: { textAlign },
  content: runs.map(([text, format]) => ({
    type: 'text',
    text,
    marks: format.split(' ').filter(Boolean).map((one) => (one === '粗' ? { type: 'bold' } : one === '斜' ? { type: 'italic' } : { type: 'textStyle', attrs: { fontSize: Number(one) } })),
  })),
});

/** 打开一篇新文章，正文是这几块。 */
async function open(...content: DocJson[]): Promise<{ r: Rig; shown: () => unknown[][] }> {
  const r = (rig = await bootRenderer());
  await r.actions.newArticle();
  r.controller.replaceContent({ type: 'doc', content });
  return { r, shown: () => shape(r.controller.editor.getJSON() as DocJson) };
}

it('选区跨了段、头尾那一段里却一个字都没选中（⇧↓ 选一行、从上一行末尾拖起）：那一段不算，不取它的对齐，也不改它的', async () => {
  const { r, shown } = await open(
    para('left', ['上面', '斜']),
    para('center', ['样板', '粗 18']),
    para('left', ['下面', '']),
    para('justify'),
    para('left', ['末尾', '斜']),
    para('right', ['右边', '斜']),
  );
  const { controller } = r;
  const before = shown();
  /** 从 a 的第 i 个字后面选到 b 的第 j 个字后面，刷上“斜体、右对齐”，看看前五段成了什么样，再撤销。 */
  const painted = (...range: [a: string, i: number, b: string, j: number]): unknown[][] => {
    caretIn(r, '右边', 1);
    controller.copyFormat();
    selectFrom(r, ...range);
    controller.pasteFormat();
    const after = shown();
    if (JSON.stringify(after) !== JSON.stringify(before)) controller.undo();
    expect(shown()).toEqual(before);
    return after.slice(0, 5);
  };
  const italic = ['right', ['样板', '斜']];

  expect(painted('样板', 0, '样板', 2)).toEqual([before[0], italic, before[2], before[3], before[4]]);
  expect(painted('样板', 0, '下面', 0)).toEqual([before[0], italic, before[2], before[3], before[4]]);
  expect(painted('上面', 2, '样板', 2)).toEqual([before[0], italic, before[2], before[3], before[4]]);
  expect(painted('上面', 2, '下面', 0)).toEqual([before[0], italic, before[2], before[3], before[4]]);
  // 这样选中的只是一段话里的几个字：和只选这几个字一样，不改对齐
  expect(painted('样板', 1, '下面', 0)).toEqual([before[0], ['center', ['样', '粗 18'], ['板', '斜']], before[2], before[3], before[4]]);
  expect(painted('上面', 2, '样板', 1)).toEqual([before[0], ['center', ['样', '斜'], ['板', '粗 18']], before[2], before[3], before[4]]);
  // 只选中了两段之间的那一下换行：什么都没有选中
  expect(painted('样板', 2, '下面', 0)).toEqual(before.slice(0, 5));
  // 两段都选中了字，都算；夹在中间的空行也算
  expect(painted('样板', 1, '末尾', 1)).toEqual([before[0], ['right', ['样', '粗 18'], ['板', '斜']], ['right', ['下面', '斜']], ['right'], ['right', ['末尾', '斜']]]);

  /** 从选中的地方取格式，刷到“末尾”整段上。 */
  const picked = (...range: [a: string, i: number, b: string, j: number]): unknown => {
    selectFrom(r, ...range);
    controller.copyFormat();
    select(r, '末尾');
    controller.pasteFormat();
    const line = shown()[4];
    if (JSON.stringify(line) !== JSON.stringify(before[4])) controller.undo();
    expect(shown()).toEqual(before);
    return line;
  };
  expect(picked('样板', 0, '样板', 2)).toEqual(['center', ['末尾', '粗 18']]);
  expect(picked('样板', 0, '下面', 0)).toEqual(['center', ['末尾', '粗 18']]);
  expect(picked('上面', 2, '样板', 2)).toEqual(['center', ['末尾', '粗 18']]); // 文字和对齐来自同一段
  expect(picked('上面', 2, '样板', 1)).toEqual(['left', ['末尾', '粗 18']]); // 只有几个字：不带对齐
  expect(picked('样板', 1, '下面', 0)).toEqual(['left', ['末尾', '粗 18']]);
  expect(picked('上面', 1, '样板', 1)).toEqual(before[4]); // 两段都选中了字：以第一个字为准（斜体、左对齐，和“末尾”本来就一样）
  // 从上面的空行选起：第一个字在下面那一段，对齐也是那一段的
  const { from, to } = rangeOf(r, '末尾');
  controller.editor.commands.setTextSelection({ from: from - 2, to });
  controller.copyFormat();
  select(r, '样板');
  controller.pasteFormat();
  expect(shown()[1]).toEqual(['left', ['样板', '斜']]);
  expect(r.main.reported).toEqual([]);
});

it('选中了表格里的几格：取的是第一格的格式，不管是往哪边拖出来的；只选中一处引用，取的是它自己的格式', async () => {
  const cell = (...content: DocJson[]): DocJson => ({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content });
  const row = (...content: DocJson[]): DocJson => ({ type: 'tableRow', content });
  const cite: DocJson = { type: 'citation', attrs: { target: 'x', quote: null, before: '', after: '', show: 'title', paren: true }, marks: [{ type: 'bold' }] };
  const line = para('left', ['见', ''], ['后面', '斜']);
  line.content!.splice(1, 0, cite);
  const { r, shown } = await open(
    {
      type: 'figure',
      attrs: { align: 'center', width: null },
      content: [
        { type: 'table', attrs: { widths: null }, content: [row(cell(para('right', ['甲', '粗'])), cell(para('center', ['乙', '斜']))), row(cell(para('left', ['丙', ''])), cell(para('justify', ['丁', '18'])))] },
        { type: 'caption' },
      ],
    },
    line,
    para('left', ['目标', '斜 18']),
  );
  const { controller } = r;
  const { view } = controller.editor;
  const cellOf = (text: string): number => {
    const $pos = controller.editor.state.doc.resolve(rangeOf(r, text).from);
    return $pos.before($pos.depth - 1);
  };
  /** 取现在选中的地方的格式，刷到“目标”整段上。 */
  const picked = (): unknown => {
    controller.copyFormat();
    select(r, '目标');
    controller.pasteFormat();
    const last = shown().at(-1);
    controller.undo();
    return last;
  };
  for (const [from, to] of [['甲', '丁'], ['丁', '甲'], ['乙', '丙']] as const) {
    const { doc, tr } = controller.editor.state;
    view.dispatch(tr.setSelection(CellSelection.create(doc, cellOf(from), cellOf(to))));
    expect(picked(), `从${from}拖到${to}`).toEqual(['right', ['目标', '粗']]);
  }

  const at = rangeOf(r, '见').to;
  controller.editor.commands.setTextSelection({ from: at, to: at + 1 });
  expect(picked()).toEqual(['left', ['目标', '粗']]); // 不是它前面那个字的
  expect(r.main.reported).toEqual([]);
});

it('连着点几下算一笔：第二下、第三下先收回前一下刷的，再刷这时选中的；撤销一次就回去；前一下什么都没改的，不会去撤销别的', async () => {
  const { r, shown } = await open(para('center', ['样板文字', '粗 18']), para('left', ['目标段落在这里', '斜']));
  const { controller } = r;
  const [head, target] = shown();
  const italic = (text: string): [string, string] => [text, '斜'];
  /** 连着点的又一下：按下，选中了一个词（一整段），松开。 */
  const again = (needle: string): void => {
    controller.painterPress(true);
    select(r, needle);
    controller.painterRelease();
  };
  caretIn(r, '样板文字', 1);
  controller.startPainter('sticky'); // 粗、18 磅、居中

  // 点一下：刷那个词，这一段也居中
  brushClick(r, '目标段落在这里', 1);
  expect(shown()[1]![0]).toBe('center');
  // 紧接着的第二下，按下的时候字已经回到原处：双击选中的才是点到的那个词。刷的只是这个词，这一段的对齐没有动
  controller.painterPress(true);
  expect(shown()).toEqual([head, target]);
  select(r, '目标');
  controller.painterRelease();
  expect(shown()).toEqual([head, ['left', ['目标', '粗 18'], italic('段落在这里')]]);
  // 第三下选中整段：都刷上，合起来是一步撤销
  again('目标段落在这里');
  expect(shown()).toEqual([head, ['center', ['目标段落在这里', '粗 18']]]);
  controller.undo();
  expect(shown()).toEqual([head, target]);

  // 点在样板自己身上，什么都没改：第二下不能把之前的编辑撤销掉
  caretIn(r, '目标段落在这里', 7);
  typeText(controller, '。');
  const typed = [head, ['left', italic('目标段落在这里。')]];
  expect(shown()).toEqual(typed);
  brushClick(r, '样板文字', 1);
  again('样板');
  expect(shown()).toEqual(typed);

  // 点过之后正文又改了：不收回
  brushClick(r, '目标段落在这里', 1);
  select(r, '这里');
  controller.toggle('underline');
  const latest = shown();
  controller.painterPress(true);
  expect(shown()).toEqual(latest);
  controller.painterRelease();
  expect(r.main.reported).toEqual([]);
});

it('刷一次就放下的刷子也是连着点几下算一笔：双击只刷那个词、对齐不动，三击刷整段，一步撤销；第一下松开刷子就放下了，不是连着点的不再刷', async () => {
  const { r, shown } = await open(para('center', ['样板文字', '粗 18']), para('left', ['目标段落在这里', '斜']), para('left', ['另一段', '斜']));
  const { controller } = r;
  const [head, target, other] = shown();
  const painter = (): unknown => controller.getSnapshot().painter;
  caretIn(r, '样板文字', 1);
  controller.startPainter('once'); // 粗、18 磅、居中

  // 第一下：光标停在段里，刷那个词，这一段也居中；刷子这就放下了
  brushClick(r, '目标段落在这里', 1);
  expect(painter()).toBeNull();
  expect(shown()[1]![0]).toBe('center');
  // 紧跟着的第二下还算这一笔：按下时前一下刷的已经收回，松开时刷的是选中的那个词——一段话里的几个字，不带对齐
  expect(controller.painterPress(true)).toBe(true);
  expect(shown()).toEqual([head, target, other]);
  select(r, '目标');
  controller.painterRelease();
  expect(shown()).toEqual([head, ['left', ['目标', '粗 18'], ['段落在这里', '斜']], other]);
  // 第三下选中了整段：整段刷上，对齐也带上
  expect(controller.painterPress(true)).toBe(true);
  select(r, '目标段落在这里');
  controller.painterRelease();
  const painted = [head, ['center', ['目标段落在这里', '粗 18']], other];
  expect(shown()).toEqual(painted);
  expect(painter()).toBeNull();

  // 再往下的一下，编辑器又当成单击：不是连着点了，刷子早已放下，不刷
  expect(controller.painterPress()).toBe(false);
  caretIn(r, '另一段', 1);
  controller.painterRelease();
  expect(shown()).toEqual(painted);
  // 隔了一下之后，再来“连着点的一下”也不算
  expect(controller.painterPress(true)).toBe(false);
  select(r, '另一段');
  controller.painterRelease();
  expect(shown()).toEqual(painted);

  // 三下合起来是一步撤销
  controller.undo();
  expect(shown()).toEqual([head, target, other]);
  controller.redo();
  expect(shown()).toEqual(painted);
  expect(r.main.reported).toEqual([]);
});

it('连着点的后一下什么都没改（双击的词本来就是样板的样子）：前一下收回得不留痕迹，“重做”不会凭空亮；自己撤销过的那一步照样能重做；主进程里的也是原样', async () => {
  for (const mode of ['sticky', 'once'] as const) {
    const { r, shown } = await open(para('center', ['样板文字', '粗 18']), para('right', ['目标', '粗 18'], ['段落', '斜']));
    const { controller, main } = r;
    const a = r.current();
    const buttons = async (): Promise<[boolean, boolean]> => {
      await Promise.resolve(); // 工具栏的状态在微任务里更新
      const { canUndo, canRedo } = controller.getSnapshot();
      return [canUndo, canRedo];
    };
    // 自己先改一处、再撤销：“重做”亮着，是自己的这一步
    select(r, '段落');
    controller.toggle('underline');
    controller.undo();
    const before = shown();
    const had = await buttons();
    expect(had[1]).toBe(true);

    caretIn(r, '样板文字', 1);
    controller.startPainter(mode); // 粗、18 磅、居中
    brushClick(r, '目标段落', 1); // “目标”本来就是粗、18 磅：变的只有对齐
    expect(shown()[1]![0]).toBe('center');
    controller.painterPress(true);
    select(r, '目标');
    controller.painterRelease(); // 选中的是一个词，不带对齐；这个词又本来就是这样：什么都不改
    expect(shown()).toEqual(before);
    expect(await buttons()).toEqual(had);
    await main.settle();
    expect(shape(main.vault.getDoc(a))).toEqual(before);

    // 重做的是自己撤销的那一步（下划线），不是刷子第一下改的对齐
    controller.redo();
    expect(shown()[1]).toEqual(['right', ['目标', '粗 18'], ['段落', '斜 线']]);
    controller.stopPainter();
    expect(main.reported).toEqual([]);
    await rig?.dispose();
    rig = undefined;
  }
});

it('连着点的两下之间编辑器的状态变过、正文没变：前一下照样收回（这时走的是撤销）；正文变过就不收回', async () => {
  const { r, shown } = await open(para('center', ['样板文字', '粗 18']), para('left', ['目标段落在这里', '斜']));
  const { controller } = r;
  const { view } = controller.editor;
  const [head, target] = shown();
  caretIn(r, '样板文字', 1);
  controller.startPainter('sticky');

  brushClick(r, '目标段落在这里', 1);
  expect(shown()[1]![0]).toBe('center');
  view.dispatch(view.state.tr.setMeta('别的事', true)); // 不改正文的一下，比如一张图片正在放进来
  controller.painterPress(true);
  expect(shown()).toEqual([head, target]);
  select(r, '目标');
  controller.painterRelease();
  expect(shown()).toEqual([head, ['left', ['目标', '粗 18'], ['段落在这里', '斜']]]);
  controller.undo();
  expect(shown()).toEqual([head, target]);
  expect(r.main.reported).toEqual([]);
});

it('段末有手动换行（⇧回车）的段落：看得见的字都选上了就算整段，对齐一起取、一起刷；换行在中间的，只选前半截不算', async () => {
  const br: DocJson = { type: 'hardBreak' };
  const sample = para('center', ['样板', '粗']);
  sample.content!.push(br);
  const tail = para('left', ['末尾换行', '']);
  tail.content!.push(br);
  const middle = para('left', ['前半', '']);
  middle.content!.push(br, { type: 'text', text: '后半' });
  const { r, shown } = await open(sample, tail, middle, para('right', ['靠右', '斜']));
  const { controller } = r;
  const before = shown();

  // 取：样板那一段末尾有个手动换行，只选中了“样板”两个字——整段的字都选上了，带对齐
  select(r, '样板');
  controller.copyFormat();
  select(r, '靠右');
  controller.pasteFormat();
  expect(shown()[3]).toEqual(['center', ['靠右', '粗']]);
  controller.undo();

  // 刷：目标段末尾有个手动换行，选中了它全部的字——算整段，改对齐
  select(r, '末尾换行');
  controller.pasteFormat();
  expect(shown()[1]).toEqual(['center', ['末尾换行', '粗'], ['↵', '']]);
  controller.undo();
  // 换行在中间：只选了前半截，还有字没选上，不算整段
  select(r, '前半');
  controller.pasteFormat();
  expect(shown()[2]).toEqual(['left', ['前半', '粗'], ['↵', ''], ['后半', '']]);
  controller.undo();
  expect(shown()).toEqual(before);
  expect(r.main.reported).toEqual([]);
});

it('没有选区时刷的是光标挨着的那个词；不挨着任何词（空白处、空行）时，改的是接下来在这里打的字', async () => {
  const r = (rig = await bootRenderer());
  const { main, actions, controller } = r;
  await actions.newArticle();
  const a = r.current();
  const stored = (): unknown[][] => shape(main.vault.getDoc(a));
  typeText(controller, '样板');
  controller.editor.commands.splitBlock();
  typeText(controller, 'hello brave  world');
  select(r, '样板');
  controller.toggle('bold');
  controller.setAlign('center');
  select(r, '样');
  controller.copyFormat(); // 只有“加粗”

  caretIn(r, 'brave', 2); // 词的中间
  controller.pasteFormat();
  await main.settle();
  expect(stored()[1]).toEqual([J, ['hello ', ''], ['brave', '粗'], ['  world', '']]);
  expect(controller.editor.state.selection.empty).toBe(true); // 光标还是光标，没有变成选区

  caretIn(r, 'hello', 5); // 紧贴在词的后面
  controller.pasteFormat();
  caretIn(r, 'world', 0); // 紧贴在词的前面
  controller.pasteFormat();
  await main.settle();
  expect(stored()[1]).toEqual([J, ['hello', '粗'], [' ', ''], ['brave', '粗'], ['  ', ''], ['world', '粗']]);

  // 两个空格中间：不挨着任何词。文档不变，接下来在这里打的字是粗的
  const before = JSON.stringify(stored());
  caretIn(r, 'brave', 6);
  controller.pasteFormat();
  await main.settle();
  expect(JSON.stringify(stored())).toBe(before);
  typeText(controller, '新');
  await main.settle();
  expect(stored()[1]).toEqual([J, ['hello', '粗'], [' ', ''], ['brave', '粗'], [' ', ''], ['新', '粗'], [' ', ''], ['world', '粗']]);

  // 空行：取的是光标处的格式（连对齐方式），空行变成居中，接着打的字是粗的
  caretIn(r, '样板', 1);
  controller.copyFormat();
  controller.editor.commands.setTextSelection(controller.editor.state.doc.content.size);
  controller.editor.commands.splitBlock();
  controller.clearFormat(); // 一个不带任何格式、默认对齐的空行
  await main.settle();
  expect(stored()[2]).toEqual([J]);
  controller.pasteFormat();
  typeText(controller, '空行上');
  await main.settle();
  expect(stored()[2]).toEqual(['center', ['空行上', '粗']]);

  // 中文没有空格，按词典分词：刷到的是光标所在的那个词，和在那儿双击会选中的一样
  controller.editor.commands.splitBlock();
  controller.clearFormat();
  const sentence = '今天天气很好我们去公园散步';
  typeText(controller, sentence);
  select(r, '样');
  controller.copyFormat();
  const at = 3; // 光标在“今天天|气…”
  const words = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(sentence)].filter((s) => s.isWordLike);
  const word = words.find((s) => s.index <= at && at <= s.index + s.segment.length)!;
  expect(word.segment.length).toBeLessThan(sentence.length); // 确实分了词
  caretIn(r, sentence, at);
  controller.pasteFormat();
  await main.settle();
  const painted = (stored()[3] as [string, string][]).slice(1).filter(([, marks]) => marks === '粗');
  expect(painted).toEqual([[word.segment, '粗']]);
  expect(main.reported).toEqual([]);
});

it('取格式：光标处取的是“接下来要打的字”的格式；硬换行不妨碍取和刷', async () => {
  const r = (rig = await bootRenderer());
  const { main, actions, controller } = r;
  await actions.newArticle();
  const a = r.current();
  const stored = (): unknown[][] => shape(main.vault.getDoc(a));
  typeText(controller, '甲乙丙丁');

  // 光标处刚点了斜体、选了字号，还没打字：取到的就是它（工具栏上显示的那个）
  caretIn(r, '甲乙丙丁', 4);
  controller.toggle('italic');
  controller.setFontSize(20);
  controller.copyFormat();
  select(r, '甲乙');
  controller.pasteFormat();
  await main.settle();
  expect(stored()).toEqual([[J, ['甲乙', '斜 20'], ['丙丁', '']]]);

  // 刷过的文字，标记正好是取下来的那一组：原来的斜体、字号都不留
  select(r, '丙丁');
  controller.toggle('underline');
  select(r, '丙');
  controller.copyFormat();
  select(r, '甲');
  controller.pasteFormat();
  await main.settle();
  expect(main.vault.getDoc(a).content![0]!.content![0]).toEqual({ type: 'text', marks: [{ type: 'underline' }], text: '甲' });

  // 一段里有硬换行（Shift+回车）：选区盖过它也照样刷，换行本身留着
  controller.editor.commands.setTextSelection(rangeOf(r, '乙').to);
  controller.editor.commands.setHardBreak();
  await main.settle();
  expect((stored()[0] as unknown[]).map((x) => (Array.isArray(x) ? x[0] : x))).toEqual([J, '甲', '乙', '↵', '丙丁']);
  select(r, '甲');
  controller.copyFormat(); // 下划线
  controller.editor.commands.selectAll();
  controller.pasteFormat();
  await main.settle();
  expect(rig.screen()).toBe('甲乙\n丙丁');
  expect((stored()[0] as [string, string][]).slice(1).every(([, marks]) => marks === '线')).toBe(true);
  expect(main.reported).toEqual([]);
});

it('刷子：单击拿起、刷一次就放下；双击一直拿着，每刷一处是一步撤销；放下之后取下来的格式还在', async () => {
  const { r, stored } = await sample();
  const { main, controller } = r;
  const painter = (): unknown => controller.getSnapshot().painter;
  expect(painter()).toBeNull();

  // 没拿着刷子：在正文里按鼠标、选文字，什么都不会刷
  brushOver(r, '目标');
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标段落在这里', '斜']]);

  // 拿起（取的是选中的“样板”的格式），刷一处
  select(r, '样板');
  controller.startPainter('once');
  expect(painter()).toBe('once');
  brushOver(r, '目标');
  expect(painter()).toBeNull(); // 刷完就放下了
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '粗 18'], ['段落在这里', '斜']]);
  brushOver(r, '这里'); // 已经放下：不再刷
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '粗 18'], ['段落在这里', '斜']]);

  // 一直拿着：连刷两处，各是一步撤销
  select(r, '样板');
  controller.startPainter('sticky');
  expect(painter()).toBe('sticky');
  brushOver(r, '段落');
  brushOver(r, '这里');
  expect(painter()).toBe('sticky');
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标段落', '粗 18'], ['在', '斜'], ['这里', '粗 18']]);
  controller.undo();
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标段落', '粗 18'], ['在这里', '斜']]);
  controller.undo();
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '粗 18'], ['段落在这里', '斜']]);

  // 点一下（没有选区）：刷的是那个词——这里一整句是一个“词”也好、几个也好，至少点到的那个字变了
  brushClick(r, '在这里', 1);
  await main.settle();
  expect(painter()).toBe('sticky');
  const run = (stored()[1] as [string, string][]).slice(1).find(([text]) => text.includes('在'))!;
  expect(run[1]).toBe('粗 18');

  // 放下（Esc、或者再点一次按钮）
  expect(controller.stopPainter()).toBe(true);
  expect(painter()).toBeNull();
  expect(controller.stopPainter()).toBe(false);
  // 放下之后，“粘贴格式”用的还是刚才那份
  const mid = rangeOf(r, '样板文字');
  controller.editor.commands.setTextSelection({ from: mid.from, to: mid.to });
  controller.toggle('bold');
  await main.settle();
  expect(stored()[0]).toEqual(['center', ['样板文字', '18']]);
  expect(controller.pasteFormat()).toBe('done');
  await main.settle();
  expect(stored()[0]).toEqual(['center', ['样板文字', '粗 18']]);

  // 刷一次的刷子，哪怕这一下什么都没改变（本来就是这个格式），也算用过了
  select(r, '样板');
  controller.startPainter('once');
  brushOver(r, '文字');
  expect(painter()).toBeNull();
  expect(main.reported).toEqual([]);
});

it('刷子可以从一篇刷到另一篇；只读的文章刷不了，在它上面点不算用掉刷子；文件内容整体换掉之后刷子作废', async () => {
  const { r, a } = await sample();
  const { main, actions, controller, getState } = r;
  const painter = (): unknown => controller.getSnapshot().painter;

  await actions.newArticle();
  const b = r.current();
  typeText(controller, '另一篇里的字');
  await main.settle();

  // 在甲里拿起刷子，切到乙去刷
  await actions.selectArticle(a);
  select(r, '样板');
  controller.startPainter('once');
  await actions.selectArticle(b);
  expect(painter()).toBe('once');
  brushOver(r, '另一篇');
  expect(painter()).toBeNull();
  await main.settle();
  expect(shape(main.vault.getDoc(b))).toEqual([[J, ['另一篇', '粗 18'], ['里的字', '']]]);
  expect(shape(main.vault.getDoc(a))[0]).toEqual(['center', ['样板文字', '粗 18']]); // 甲没有被动过

  // 乙进了回收站：只读
  await actions.selectArticle(a);
  caretIn(r, '目标段落在这里', 2);
  controller.startPainter('sticky'); // 斜体 + 左对齐
  await actions.trashArticle(b);
  await actions.openFromList(b);
  expect(controller.getSnapshot()).toMatchObject({ articleId: b, editable: false, painter: 'sticky' });
  const before = JSON.stringify(main.vault.getDoc(b));
  expect(controller.painterPress()).toBe(false);
  select(r, '里的字');
  controller.painterRelease();
  expect(controller.pasteFormat()).toBe('readonly');
  await actions.runCommand('pasteFormat');
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(b))).toBe(before);
  expect(rig!.screen()).toBe('另一篇里的字');
  expect(painter()).toBe('sticky'); // 刷子还拿着
  expect(getState().toasts.filter((t) => t.level !== 'info')).toEqual([]);

  // 只读的文章里拿不起刷子，但可以“复制格式”（只是看，不改）
  controller.stopPainter();
  controller.startPainter('once');
  expect(painter()).toBeNull();
  select(r, '另一篇');
  expect(controller.copyFormat()).toBe(true);
  await actions.selectArticle(a);
  select(r, '目标段落在这里');
  expect(controller.pasteFormat()).toBe('done');
  await main.settle();
  expect(shape(main.vault.getDoc(a))[1]).toEqual(['left', ['目标段落在这里', '粗 18']]);

  // 放弃未保存的修改：内容整体换掉了，刷子放下，取下来的格式也作废
  expect(await actions.saveFile()).toBe(true);
  typeText(controller, '保存之后又写的');
  controller.startPainter('sticky');
  expect(painter()).toBe('sticky');
  main.confirmAnswers.push(0);
  await actions.revertFile();
  await main.settle();
  expect(painter()).toBeNull();
  expect(controller.articleId).toBe(a); // 还是这一篇，内容回到了保存时的样子
  expect(rig!.screen()).not.toContain('保存之后又写的');
  select(r, '目标');
  expect(controller.pasteFormat()).toBe('nothing');
  await actions.runCommand('pasteFormat');
  expect(getState().toasts.at(-1)).toMatchObject({ level: 'info', message: '还没有可以粘贴的格式：先在带格式的文字上用一次“复制格式”（或格式刷）。' });
  await main.settle();
  expect(main.vault.isDirty).toBe(false);
  expect(main.reported).toEqual([]);
});

it('按下鼠标之后屏幕上换了一篇：这一下不算，新出现的那一篇不会被刷', async () => {
  const { r, a } = await sample();
  const { main, actions, controller } = r;
  await actions.newArticle();
  const b = r.current();
  typeText(controller, '另一篇里的字');
  controller.editor.commands.selectAll(); // 乙里留着一个选区
  await main.settle();

  await actions.selectArticle(a);
  select(r, '样板');
  controller.startPainter('once');
  expect(controller.painterPress()).toBe(true); // 在甲里按下
  await actions.selectArticle(b); // 还没松开，屏幕上换成了乙（带着它原来的选区）
  controller.painterRelease();
  await main.settle();
  expect(shape(main.vault.getDoc(b))).toEqual([[J, ['另一篇里的字', '']]]);
  expect(controller.getSnapshot().painter).toBe('once'); // 没刷成，刷子还拿着

  // 接下来在乙里正常刷一次
  brushOver(r, '里的');
  await main.settle();
  expect(shape(main.vault.getDoc(b))).toEqual([[J, ['另一篇', ''], ['里的', '粗 18'], ['字', '']]]);
  expect(controller.getSnapshot().painter).toBeNull();
  expect(main.reported).toEqual([]);
});

it('菜单命令：焦点不在正文里（或者还没取过格式）时不动正文；刷过的格式同步给主进程并能存进文件', async () => {
  const { r, a, stored } = await sample();
  const { main, actions, controller, getState } = r;

  // 还没取过格式就粘贴：正文不变，提示一句
  select(r, '目标');
  await actions.runCommand('pasteFormat');
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标段落在这里', '斜']]);
  expect(getState().toasts.map((t) => t.level)).toEqual(['info']);

  select(r, '样板');
  await actions.runCommand('copyFormat');
  select(r, '目标');
  await actions.runCommand('pasteFormat');
  await main.settle();
  expect(stored()[1]).toEqual(['left', ['目标', '粗 18'], ['段落在这里', '斜']]);

  // 存盘，再从主进程读回来：格式都在
  expect(await actions.saveFile()).toBe(true);
  await main.settle();
  expect(main.vault.isDirty).toBe(false);
  expect(shape(main.vault.getDoc(a))[1]).toEqual(['left', ['目标', '粗 18'], ['段落在这里', '斜']]);
  expect(main.reported).toEqual([]);
});
