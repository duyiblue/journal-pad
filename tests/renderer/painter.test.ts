/**
 * 格式刷（工具栏上的刷子，以及菜单里的“复制格式 / 粘贴格式”）。
 *
 * 这里测的是规则和状态：取下来的是什么、刷到哪儿、什么时候连对齐方式一起、刷子什么时候放下，
 * 以及它和“切换文章”“只读”“撤销”“同步给主进程”之间的关系。鼠标在真实页面里的手势见 tests/e2e/painter.e2e.ts。
 */

import { afterEach, expect, it } from 'vitest';
import { DEFAULT_ALIGN } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, typeText, type Rig } from './harness';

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

/** 屏幕上（编辑器里）某段文字在文档里的位置。 */
function rangeOf(r: Rig, needle: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  r.controller.editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const at = node.textContent.indexOf(needle);
    if (at >= 0 && !found) found = { from: pos + 1 + at, to: pos + 1 + at + needle.length };
    return false;
  });
  if (!found) throw new Error(`屏幕上没有“${needle}”`);
  return found;
}

function select(r: Rig, needle: string): void {
  r.controller.editor.commands.setTextSelection(rangeOf(r, needle));
}

/** 把光标放在某段文字的第 offset 个字符之后（0 就是它前面）。 */
function caretIn(r: Rig, needle: string, offset: number): void {
  r.controller.editor.commands.setTextSelection(rangeOf(r, needle).from + offset);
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

it('取格式：光标处取的是“接下来要打的字”的格式；什么都没设的 textStyle 不带走；硬换行不妨碍取和刷', async () => {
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

  // 文档里有一个什么都没设的 textStyle（粘贴进来的内容里会有）：它不算格式
  const { schema } = controller.editor;
  const blank = schema.marks.textStyle!.create();
  const view = controller.editor.view;
  const cd = rangeOf(r, '丙丁');
  view.dispatch(view.state.tr.addMark(cd.from, cd.to, blank).addMark(cd.from, cd.to, schema.marks.underline!.create()));
  select(r, '丙');
  controller.copyFormat();
  select(r, '甲');
  controller.pasteFormat();
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(a).content![0]!.content![0])).toBe(
    JSON.stringify({ type: 'text', marks: [{ type: 'underline' }], text: '甲' }),
  );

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

it('看不出差别的不算差别：文字上只多一个什么都没设的 textStyle 时，刷上“没有格式”不留下任何改动', async () => {
  const r = (rig = await bootRenderer());
  const { main, actions, controller } = r;
  await actions.newArticle();
  const a = r.current();
  typeText(controller, '甲乙丙丁');
  const { schema } = controller.editor;
  const view = controller.editor.view;
  const cd = rangeOf(r, '丙丁');
  view.dispatch(view.state.tr.addMark(cd.from, cd.to, schema.marks.textStyle!.create()));
  await main.settle();
  expect(await actions.saveFile()).toBe(true);
  await main.settle();
  const saved = JSON.stringify(main.vault.getDoc(a));
  expect(saved).toContain('textStyle');

  select(r, '甲');
  controller.copyFormat(); // 没有格式
  select(r, '乙丙丁');
  expect(controller.pasteFormat()).toBe('done');
  caretIn(r, '丙丁', 1);
  expect(controller.pasteFormat()).toBe('done'); // 光标挨着的词也是一样
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(a))).toBe(saved);
  expect(main.vault.isDirty).toBe(false);
  expect(controller.getSnapshot().canUndo).toBe(true);
  controller.undo(); // 撤销的是最后一次真正的修改（加上那个空的 textStyle），不是什么“刷格式”
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(a))).not.toContain('textStyle');
  controller.redo();

  // 真有差别时照常刷：刷过的文字上只有样板的格式，那个空的 textStyle 顺带去掉了
  select(r, '甲');
  controller.toggle('bold');
  controller.copyFormat();
  select(r, '丙');
  controller.pasteFormat();
  await main.settle();
  expect(main.vault.getDoc(a).content![0]!.content).toEqual([
    { type: 'text', marks: [{ type: 'bold' }], text: '甲' },
    { type: 'text', text: '乙' },
    { type: 'text', marks: [{ type: 'bold' }], text: '丙' },
    { type: 'text', marks: [{ type: 'textStyle', attrs: { fontFamily: null, fontSize: null } }], text: '丁' },
  ]);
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
