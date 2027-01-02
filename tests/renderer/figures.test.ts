/**
 * 物体（图片、表格）的规则：放在哪儿、光标去哪儿、一步撤销；往物体里粘贴（不拆开它）、从物体里复制；
 * 放图片要等一会儿时（期间打字、换文章、变只读）怎么办；对齐；表格的增删行列、合并拆分、列宽、新格子的对齐；
 * 和主进程的同步、字数，空白草稿，只读。
 * 鼠标和键盘在真实页面里的手势（点选、拖角、拖列线、方向键、粘贴、拖进来）见 tests/e2e/figures.e2e.ts。
 */

import { closeHistory } from '@tiptap/pm/history';
import { Fragment, Slice } from '@tiptap/pm/model';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { CellSelection, TableMap } from '@tiptap/pm/tables';
import type { DecorationSet } from '@tiptap/pm/view';
import { afterEach, expect, it, vi } from 'vitest';
import { JournalPadError } from '../../src/shared/errors';
import { zh } from '../../src/shared/i18n/zh';
import { countText, DEFAULT_ALIGN, docToText } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { blockAt, bootRenderer, caretIn, copyPaste, fromWeb, levels, paste, pasteRich, pickFigure, press, rangeOf, select, selectFrom, startComposing, typeText, type Rig } from './harness';

let rig: Rig | undefined;
const fake = globalThis as { __jpImageSize?: unknown; __jpImageDecode?: unknown };
afterEach(async () => {
  fake.__jpImageSize = { width: 640, height: 480 };
  fake.__jpImageDecode = null;
  await rig?.dispose();
  rig = undefined;
});

/** 工具栏、状态栏看到的状态（编辑之后下一刻才更新）。 */
async function snapshot(r: Rig): Promise<ReturnType<Rig['controller']['getSnapshot']>> {
  await Promise.resolve();
  return r.controller.getSnapshot();
}

/** 一张“图片”：PNG 的签名加上一些字节（存取不解码；量大小时测试台当它是 640×480，见 setup.ts）。 */
function png(seed: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.from(`图片${seed}`.repeat(30))]);
}

/** 一段文字，换行写成 ⏎。 */
const textOf = (node: DocJson | undefined): string => (node?.content ?? []).map((c) => (c.type === 'hardBreak' ? '⏎' : (c.text ?? ''))).join('');

/** 文档的大样：一段是“p:文字”，物体是“image[题注]”“table2x3[题注]”，列表是“ul(一项|一项)”。 */
function outline(doc: DocJson): string[] {
  return (doc.content ?? []).map((n) => {
    if (n.type === 'paragraph') return `p:${textOf(n)}`;
    if (n.type === 'figure') {
      const [body, caption] = n.content!;
      const kind = body!.type === 'table' ? `table${body!.content!.length}x${body!.content![0]!.content!.length}` : 'image';
      return `${kind}[${textOf(caption)}]`;
    }
    return `ul(${(n.content ?? []).map((item) => textOf(item.content?.[0])).join('|')})`;
  });
}

/** 新建一篇文章，写上这几段。 */
async function entry(...paragraphs: string[]): Promise<{ r: Rig; id: string; screen: () => string[]; stored: () => string[] }> {
  const r = (rig ??= await bootRenderer());
  await r.actions.newArticle();
  const id = r.current();
  paragraphs.forEach((p, i) => {
    if (i > 0) r.controller.editor.commands.splitBlock();
    typeText(r.controller, p);
  });
  return {
    r,
    id,
    screen: () => outline(r.controller.editor.getJSON() as DocJson),
    stored: () => outline(r.main.vault.getDoc(id)),
  };
}

/** 往文件里放一张图片，再把它放进正文（光标处，或者 at）：和粘贴、拖进来走的是同一条路（先做标记，再放）。 */
async function insertImage(r: Rig, seed: number, at?: number): Promise<string> {
  const { id } = await r.main.session.addImage(png(seed));
  const token = r.controller.beginInsert(at);
  expect(token).not.toBeNull();
  expect(r.controller.finishInsert(token!, [{ id, width: 640, height: 480 }])).toBe('done');
  return id;
}

/** 正文里第一个表格：它的位置、节点和格子的排布。 */
function tableAt(r: Rig): { pos: number; node: import('@tiptap/pm/model').Node; map: TableMap } {
  let found: { pos: number; node: import('@tiptap/pm/model').Node } | null = null;
  r.controller.editor.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (node.type.name === 'table') found = { pos, node };
    return !found;
  });
  if (!found) throw new Error('正文里没有表格');
  const { pos, node } = found;
  return { pos, node, map: TableMap.get(node) };
}

/** 表格里第 row 行第 col 列那一格在文档里的位置。 */
function cellPos(r: Rig, row: number, col: number): number {
  const { pos, map } = tableAt(r);
  return pos + 1 + map.map[row * map.width + col]!;
}

/** 光标放进表格里的某一格。 */
function intoCell(r: Rig, row: number, col: number): void {
  r.controller.editor.commands.setTextSelection(cellPos(r, row, col) + 2);
}

/** 表格每一格的对齐方式（第一段的），一行一个数组。 */
function cellAligns(r: Rig): string[][] {
  const { node, map } = tableAt(r);
  return Array.from({ length: map.height }, (_, row) =>
    Array.from({ length: map.width }, (_, col) => node.nodeAt(map.map[row * map.width + col]!)!.firstChild!.attrs.textAlign as string),
  );
}

// ---------------------------------------------------------------------------
// 放在哪儿
// ---------------------------------------------------------------------------

it('放在一段话中间：从光标处分开，物体在两半中间，光标在后半段开头；独立成一步撤销', async () => {
  const { r, screen, stored } = await entry('上午去了海边下午下雨');
  caretIn(r, '上午去了海边下午下雨', 6);
  typeText(r.controller, '。');
  await insertImage(r, 1);
  expect(screen()).toEqual(['p:上午去了海边。', 'image[]', 'p:下午下雨']);
  typeText(r.controller, '后来');
  expect(screen()).toEqual(['p:上午去了海边。', 'image[]', 'p:后来下午下雨']);
  r.controller.undo(); // 后来
  r.controller.undo(); // 图片（刚才打的句号还在：插入之前那一步另算）
  expect(screen()).toEqual(['p:上午去了海边。下午下雨']);
  r.controller.redo();
  expect(screen()).toEqual(['p:上午去了海边。', 'image[]', 'p:下午下雨']);
  await r.main.settle();
  expect(stored()).toEqual(screen());
});

it('段首：放在这一段前面，光标还在这一段开头；段末、空行：放在这一段后面，光标到下面一个空行（下面本来就是空行就用它）', async () => {
  const { r, screen } = await entry('第一段', '', '第三段');
  caretIn(r, '第一段', 0);
  await insertImage(r, 1);
  expect(screen()).toEqual(['image[]', 'p:第一段', 'p:', 'p:第三段']);
  typeText(r.controller, '开头');
  expect(screen()).toEqual(['image[]', 'p:开头第一段', 'p:', 'p:第三段']);

  caretIn(r, '开头第一段', 5);
  await insertImage(r, 2);
  expect(screen()).toEqual(['image[]', 'p:开头第一段', 'image[]', 'p:', 'p:第三段']);
  typeText(r.controller, '接着写');
  expect(screen()).toEqual(['image[]', 'p:开头第一段', 'image[]', 'p:接着写', 'p:第三段']);

  // 末尾，下面不是空行：新起一行
  caretIn(r, '第三段', 3);
  await insertImage(r, 3);
  expect(screen()).toEqual(['image[]', 'p:开头第一段', 'image[]', 'p:接着写', 'p:第三段', 'image[]', 'p:']);
});

it('在列表里：列表从光标处断开，物体独占一行（物体不能放进列表里）', async () => {
  const { r, screen } = await entry('甲乙', '丙丁');
  r.controller.editor.commands.selectAll();
  r.controller.toggle('bulletList');
  caretIn(r, '甲乙', 1);
  await insertImage(r, 1);
  expect(screen()).toEqual(['ul(甲)', 'image[]', 'ul(乙|丙丁)']);
  typeText(r.controller, '·');
  expect(screen()).toEqual(['ul(甲)', 'image[]', 'ul(·乙|丙丁)']);
});

it('光标在题注里、表格里，或者选中了一个物体：新的物体放在那个物体后面', async () => {
  const { r, screen } = await entry('开头');
  await insertImage(r, 1);
  // 光标到题注里写几个字，再放一张
  const fig = r.controller.editor.state.doc.child(1);
  r.controller.editor.commands.setTextSelection(rangeOf(r, '开头').to + 1 + fig.nodeSize - 2);
  typeText(r.controller, '一号');
  expect(screen()).toEqual(['p:开头', 'image[一号]', 'p:']);
  await insertImage(r, 2);
  expect(screen()).toEqual(['p:开头', 'image[一号]', 'image[]', 'p:']);
  // 选中第一张，放一个表格
  r.controller.editor.view.dispatch(r.controller.editor.state.tr.setSelection(NodeSelection.create(r.controller.editor.state.doc, rangeOf(r, '开头').to + 1)));
  press(r, 'Tab'); // 不会打一个制表符把它顶替掉
  r.controller.insertTable(2, 2);
  expect(screen()).toEqual(['p:开头', 'image[一号]', 'table2x2[]', 'p:', 'image[]', 'p:']);
  // 光标在表格里（插表格之后光标在第一格）：再放一张图片，放在表格后面
  await insertImage(r, 3);
  expect(screen()).toEqual(['p:开头', 'image[一号]', 'table2x2[]', 'image[]', 'p:', 'image[]', 'p:']);
});

// ---------------------------------------------------------------------------
// 复制、粘贴
// ---------------------------------------------------------------------------

/** 一块文字（段落、题注、名字、一句话），没有写明对齐方式，像网页来的那样。 */
const block = (type: string, text: string): DocJson => ({ type, ...(text && { content: [{ type: 'text', text }] }) });
const para = (text: string): DocJson => block('paragraph', text);
const list = (...items: string[]): DocJson => ({ type: 'bulletList', content: items.map((text) => ({ type: 'listItem', content: [para(text)] })) });
const row = (...cells: string[]): DocJson => ({ type: 'tableRow', content: cells.map((text) => ({ type: 'tableCell', content: [para(text)] })) });
const table = (...rows: DocJson[]): DocJson => ({ type: 'table', content: rows });
const rule: DocJson = { type: 'horizontalRule' };
const figure = (body: DocJson, caption = ''): DocJson => ({ type: 'figure', content: [body, block('caption', caption)] });

/** 新建一篇文章，内容就是这几块。 */
async function article(...blocks: DocJson[]): Promise<{ r: Rig; screen: () => string[] }> {
  const { r, screen } = await entry();
  const { state, view } = r.controller.editor;
  view.dispatch(state.tr.replaceWith(0, state.doc.content.size, Fragment.fromJSON(state.schema, blocks)));
  view.dispatch(closeHistory(view.state.tr)); // 后面的操作另算一步撤销
  return { r, screen };
}

/** 一段话、一个表格、又一段话。 */
const trip = () => article(para('前面这段'), figure(table(row('日期', '地点'), row('周六', '海边')), '行程表'), para('后面这段'));

/** 网页来的内容，解析出来的样子：两头和粘贴处的字接得上。 */
const web = (r: Rig, ...blocks: DocJson[]): Slice => Slice.maxOpen(Fragment.fromJSON(r.controller.editor.schema, blocks), false);

/** 正文里第一个表格每一格的文字；一格里有几段的，用“/”隔开。 */
function cells(r: Rig): string[] {
  const { node, map } = tableAt(r);
  return map.map.map((pos) => node.nodeAt(pos)!.children.map((p) => p.textContent).join('/'));
}

it('网页的列表、几段文字、带编号的纯文字：粘贴到格子中间，一项（一段）是这一格里的一段；粘贴到题注中间，都写在题注里，换行隔开；表格都不会断开', async () => {
  for (const [blocks, clip, inCell, inCaption] of [
    [[list('一', '二')], fromWeb('一\n二'), '海一/二边', '行一⏎二程表'],
    [[para('一'), para('二'), para('三')], fromWeb('一\n\n二\n\n三'), '海一/二/三边', '行一⏎二⏎三程表'],
    // 剪贴板上只有这样的纯文字时，TipTap 自己的处理是不管光标在哪儿，都放进一个编号列表
    [[para('1. 一'), para('2. 二')], { text: '1. 一\n2. 二' }, '海1. 一/2. 二边', '行1. 一⏎2. 二程表'],
  ] as const) {
    const { r, screen } = await trip();
    caretIn(r, '海边', 1);
    r.controller.setAlign('center');
    pasteRich(r, web(r, ...blocks), clip);
    expect(cells(r)).toEqual(['日期', '地点', '周六', inCell]);
    expect(new Set(tableAt(r).node.lastChild!.lastChild!.children.map((p) => p.attrs.textAlign))).toEqual(new Set(['center'])); // 对齐跟着这一格
    caretIn(r, '行程表', 1);
    pasteRich(r, web(r, ...blocks), clip);
    expect(screen()).toEqual(['p:前面这段', `table2x2[${inCaption}]`, 'p:后面这段']);
  }
});

it('交过来的内容里有的字没有套着段落（编辑器理不顺网页上的表格时会这样）：粘贴到题注里，这些字也在，连着的几个是一行；前面有一张表格的，连它一起放到后面', async () => {
  const { r, screen } = await trip();
  const loose = [{ type: 'text', text: '二' }, { type: 'text', text: '三', marks: [{ type: 'bold' }] }, row('四').content![0]!];
  const pasteLoose = (...nodes: DocJson[]): void => {
    caretIn(r, '行程表', 1);
    pasteRich(r, new Slice(Fragment.fromJSON(r.controller.editor.schema, nodes), 0, 0), fromWeb('一二三四'));
  };
  pasteLoose(table(row('一')), ...loose);
  expect(screen()).toEqual(['p:前面这段', 'table2x2[行程表]', 'table1x1[]', 'p:二三', 'p:四', 'p:后面这段']);
  pasteLoose(...loose);
  expect(screen()[1]).toBe('table2x2[行二三⏎四程表]');
});

it('网页的表格：粘贴到题注中间，题注不动，表格放在物体后面，光标到它下面；粘贴到格子里，一格对一格地放', async () => {
  const { r, screen } = await trip();
  caretIn(r, '行程表', 1);
  pasteRich(r, web(r, table(row('子', '丑'))), fromWeb('子\t丑'));
  typeText(r.controller, '接着写，');
  expect(screen()).toEqual(['p:前面这段', 'table2x2[行程表]', 'table1x2[]', 'p:接着写，后面这段']);
  // 从格子里一直选到题注：光标不在格子里，也放在物体后面
  selectFrom(r, '海边', 1, '行程表', 1);
  pasteRich(r, web(r, table(row('寅', '卯'))), fromWeb('寅\t卯'));
  expect(cells(r)).toEqual(['日期', '地点', '周六', '海程表']);
  expect(screen()).toEqual(['p:前面这段', 'table2x2[]', 'table1x2[]', 'table1x2[]', 'p:接着写，后面这段']);
  intoCell(r, 1, 0);
  paste(r, web(r, table(row('子', '丑'))), fromWeb('子\t丑')); // 这一样不用改成带格式
  expect(cells(r)).toEqual(['日期', '地点', '子', '丑']);
});

it('选中的字从正文、题注伸进了格子，再粘贴几个格子：换掉的只有选中的字，不是一格对一格地放，没选中的邻格一个字不少；带不带格式都一样，撤销就回去', async () => {
  const { r, screen } = await trip();
  const { editor } = r.controller;
  const { doc } = editor.state;
  const at = (needle: string, offset: number): number => rangeOf(r, needle).from + offset;
  const letters = (text: string): string => [...text.replace(/\s/g, '')].sort().join('');
  // 选区是从前一个位置拖到后一个位置的：后一头在格子里，prosemirror-tables 只看这一头
  const drags = [[at('前面这段', 2), at('日期', 1)], [at('后面这段', 2), at('海边', 1)], [at('行程表', 1), at('日期', 1)]] as const;
  const looks: string[][] = [];
  for (const [from, to] of drags) {
    for (const how of [paste, pasteRich]) {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
      how(r, web(r, table(row('子', '丑'))), fromWeb('子\t丑'));
      const kept = doc.textBetween(0, Math.min(from, to)) + doc.textBetween(Math.max(from, to), doc.content.size);
      expect(letters(editor.state.doc.textContent)).toBe(letters(`${kept}子丑`));
      looks.push([...screen(), cells(r).join('|')]);
      while (!editor.state.doc.eq(doc)) r.controller.undo();
    }
  }
  expect(looks.slice(0, 2)).toEqual([
    ['p:前面子\t丑期', 'table2x2[行程表]', 'p:后面这段', '|地点|周六|海边'],
    ['p:前面', 'table1x2[]', 'table2x2[行程表]', 'p:后面这段', '子|丑'],
  ]);
});

it('从题注中间选到下面的段落，复制：题注那一截也是文字，粘贴到哪儿都不会多出一张空图片；从上面的段落选到题注：是文字和一个完整的表格，后面的字不会接进它的题注', async () => {
  const { r, screen } = await trip();
  const copy = (at: () => void): void => {
    selectFrom(r, '行程表', 1, '后面这段', 2);
    copyPaste(r, at);
  };
  copy(() => caretIn(r, '前面这段', 4));
  expect(screen()).toEqual(['p:前面这段程表', 'p:后面', 'table2x2[行程表]', 'p:后面这段']);
  r.controller.undo();
  copy(() => caretIn(r, '海边', 1));
  expect(cells(r)).toEqual(['日期', '地点', '周六', '海程表/后面边']);
  copy(() => caretIn(r, '行程表', 0));
  expect(screen()).toEqual(['p:前面这段', 'table2x2[程表⏎后面行程表]', 'p:后面这段']);
  r.controller.undo();
  r.controller.undo();

  selectFrom(r, '前面这段', 2, '行程表', 2);
  copyPaste(r, () => caretIn(r, '后面这段', 2));
  expect(screen()).toEqual(['p:前面这段', 'table2x2[行程表]', 'p:后面这段', 'table2x2[行程]', 'p:这段']);
});

it('从上面的文字一直删到（粘贴到）物体里面：只剩下题注的，题注成为一段文字，不会补上一张空图片', async () => {
  const { r, screen } = await trip();
  selectFrom(r, '前面这段', 2, '海边', 1);
  r.controller.editor.commands.deleteSelection();
  expect(screen()).toEqual(['p:前面边', 'p:行程表', 'p:后面这段']);
  r.controller.undo();
  selectFrom(r, '前面这段', 2, '行程表', 1);
  paste(r, web(r, figure(table(row('子')), '新的')));
  expect(screen()).toEqual(['p:前面', 'table1x1[新的]', 'p:程表', 'p:后面这段']);
  r.controller.undo();
  expect(screen()).toEqual(['p:前面这段', 'table2x2[行程表]', 'p:后面这段']);
  // 没有题注的：什么都不留下
  const bare = await article(para('前面这段'), figure(table(row('周六', '海边'))), para('后面这段'));
  selectFrom(r, '前面这段', 2, '海边', 1);
  r.controller.editor.commands.deleteSelection();
  expect(bare.screen()).toEqual(['p:前面边', 'p:后面这段']);
});

it('选中的一头在物体里面，一头在外面，按回车：选中的去掉，前后剩下的各在原处（格子里的还在那一格，题注里的还在题注里）；只剩下题注的，题注成为一段文字；撤销一步就回去', async () => {
  const { r, screen } = await trip();
  const { doc } = r.controller.editor.state;
  const both = ['日期', '地点', '周六', '海边'];
  for (const [a, i, b, j, after, left, at] of [
    ['前面这段', 2, '日期', 1, ['p:前面', 'table2x2[行程表]', 'p:后面这段'], ['期', '地点', '周六', '海边'], '期'],
    ['前面这段', 2, '海边', 1, ['p:前面', 'table1x1[行程表]', 'p:后面这段'], ['边'], '边'],
    ['海边', 1, '后面这段', 2, ['p:前面这段', 'table2x2[]', 'p:这段'], ['日期', '地点', '周六', '海'], '这段'],
    ['海边', 1, '行程表', 1, ['p:前面这段', 'table2x2[程表]', 'p:后面这段'], ['日期', '地点', '周六', '海'], '程表'],
    ['行程表', 1, '后面这段', 2, ['p:前面这段', 'table2x2[行]', 'p:这段'], both, '这段'],
    ['行程表', 1, '后面这段', 4, ['p:前面这段', 'table2x2[行]', 'p:'], both, ''],
    ['前面这段', 2, '行程表', 1, ['p:前面', 'p:程表', 'p:后面这段'], null, '程表'],
    ['前面这段', 2, '行程表', 3, ['p:前面', 'p:', 'p:后面这段'], null, ''],
    ['前面这段', 0, '后面这段', 4, ['p:'], null, ''], // 全部选中了
  ] as const) {
    selectFrom(r, a, i, b, j);
    press(r, 'Enter');
    expect(screen()).toEqual(after);
    if (left) expect(cells(r)).toEqual(left);
    const { $from, empty } = r.controller.editor.state.selection;
    expect([empty, $from.parent.textContent, $from.parentOffset]).toEqual([true, at, 0]);
    r.controller.undo();
    expect(r.controller.editor.state.doc.eq(doc)).toBe(true);
  }
  // 正文开头就是图片，从它的题注一直选到文末：图片没有选中，要留着；⌘A 才连它一起
  const top = await article(figure({ type: 'image', attrs: { src: '图片的编号' } }, '晚霞'), para('后面这段'));
  selectFrom(r, '晚霞', 0, '后面这段', 4);
  press(r, 'Enter');
  expect(top.screen()).toEqual(['image[]', 'p:']);
  r.controller.undo();
  r.controller.editor.commands.selectAll();
  press(r, 'Enter');
  expect(top.screen()).toEqual(['p:']);
});

it('全选之后用输入法打字，正文里有物体、横线的：组字一开始，它们和字都去掉，留下第一段字空着的那一行，打的字跟它开头的字一个格式；撤销一步就回去。没有物体的不动，交给浏览器', async () => {
  const photo = figure({ type: 'image', attrs: { src: '图片的编号' } }, '晚霞');
  const grid = figure(table(row('日期', '地点')), '行程表');
  const centered: DocJson = { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: '加粗', marks: [{ type: 'bold' }] }, { type: 'text', text: '的开头' }] };
  const typed: DocJson = { ...centered, content: [{ type: 'text', text: '新', marks: [{ type: 'bold' }] }] };
  const plain: DocJson = { type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN }, content: [{ type: 'text', text: '新' }] };
  for (const [blocks, left] of [
    [[photo, centered, para('下面')], typed],
    [[rule, centered, para('下面')], typed],
    [[centered, photo], typed],
    [[centered, grid, para('')], typed],
    [[grid, photo, centered, photo], typed],
    [[levels('•一项 ••下级 •二项'), photo], levels('•新')],
    [[grid, photo], plain],
  ] as const) {
    const { r } = await article(...blocks);
    const { editor } = r.controller;
    const { doc } = editor.state;
    editor.commands.selectAll();
    startComposing(r);
    typeText(r.controller, '新');
    expect(editor.getJSON()).toMatchObject({ content: [left] });
    r.controller.undo();
    expect(editor.state.doc.eq(doc)).toBe(true);
  }
  const { r } = await article(centered, para('下面'));
  const { doc } = r.controller.editor.state;
  r.controller.editor.commands.selectAll();
  startComposing(r);
  expect(r.controller.editor.state.doc).toBe(doc);
});

it('不管光标在哪儿、粘贴什么、带不带格式：物体不会断开，没有空图片，原来的字和粘贴的字、横线一个不丢，撤销就回去', async () => {
  const chat = { type: 'chat', content: [block('chatName', '小林'), block('chatMessage', '到了'), block('chatMessage', '还有')] };
  const { r } = await article(
    para('前面'),
    figure(table(row('日期', '地点'), row('周六', '海边')), '行程表'),
    figure({ type: 'image', attrs: { src: '图片的编号' } }, '晚霞'),
    figure(chat, '约饭'),
    rule,
    para(''),
    levels('•甲项 ••子项 •乙项'),
    figure({ type: 'image', attrs: { src: '图片的编号' } }, '夜景'),
    para('后面'),
  );
  const { editor } = r.controller;
  const { doc } = editor.state;
  const between = (a: string, b: string): Slice => doc.slice(rangeOf(r, a).from + 1, rangeOf(r, b).from + 1, true);
  const clips = [
    web(r, list('一', '二')),
    web(r, table(row('子', '丑'))),
    web(r, para('一'), figure(table(row('子'))), list('二')),
    between('前面', '海边'),
    between('地点', '周六'),
    between('海边', '行程表'),
    between('行程表', '晚霞'),
    between('晚霞', '还有'),
    between('还有', '约饭'),
    between('约饭', '子项'),
    between('子项', '乙项'),
    between('子项', '夜景'),
    web(r, rule),
    web(r, para('一'), rule, para('二')),
  ];
  const letters = (node: { textContent: string }): string => [...node.textContent.replace(/\s/g, '')].sort().join('');
  const rules = (content: Fragment): number => content.content.filter((node) => node.type.name === 'horizontalRule').length;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    for (let at = pos + 1; at <= pos + 1 + node.content.size; at++) {
      const index = doc.resolve(at).index(0);
      const host = doc.child(index);
      for (const [clip, how] of clips.flatMap((c) => [[c, paste], [c, pasteRich]] as const)) {
        const where = `${clip.content} → ${node}（${at - pos - 1}）${how.name}`;
        editor.commands.setTextSelection(at);
        how(r, clip);
        const now = editor.state.doc;
        now.check();
        now.descendants((n) => void (n.type.name === 'image' && expect(n.attrs.src, where).toBe('图片的编号')));
        // 物体：要么粘贴的都写在它里面，要么它一点没动
        if (host.type.name === 'figure' && now.childCount !== doc.childCount) expect(now.child(index).eq(host), where).toBe(true);
        // 光标在格子里，粘贴的是格子：一格对一格地顶替，字当然会变
        const grid = host.firstChild?.type.name === 'table' && node.type.name === 'paragraph' && now.childCount === doc.childCount;
        if (!grid) expect(letters(now), where).toBe(letters({ textContent: doc.textContent + clip.content.textBetween(0, clip.content.size) }));
        expect(rules(now.content), where).toBe(rules(doc.content) + rules(clip.content));
        r.controller.undo();
        if (!editor.state.doc.eq(doc)) r.controller.undo(); // 改成带格式的，还有粘贴那一步
        expect(editor.state.doc.eq(doc), where).toBe(true);
      }
    }
    return false;
  });
});

it('光标在格子里、题注里，粘贴的内容里有物体：都放到那个物体后面，不会从光标处把它拆成两个；光标到粘贴的内容末尾', async () => {
  const { r, screen } = await entry('开头');
  r.controller.insertTable(1, 1);
  typeText(r.controller, '格子');
  // 从头选到底（一段话、表格、空行），粘贴到格子里
  r.controller.editor.commands.setTextSelection({ from: 1, to: r.controller.editor.state.doc.content.size - 1 });
  copyPaste(r, () => caretIn(r, '格子', 1));
  typeText(r.controller, '末尾');
  expect(screen()).toEqual(['p:开头', 'table1x1[]', 'p:开头', 'table1x1[]', 'p:末尾', 'p:']);
  // 整个表格，粘贴到它自己的题注里
  pickFigure(r, 1);
  const { pos, node } = blockAt(r, 1);
  copyPaste(r, () => r.controller.editor.commands.setTextSelection(pos + node.nodeSize - 2));
  expect(screen()).toEqual(['p:开头', 'table1x1[]', 'table1x1[]', 'p:开头', 'table1x1[]', 'p:末尾', 'p:']);
});

// ---------------------------------------------------------------------------
// 放进多级列表里
// ---------------------------------------------------------------------------

/**
 * 新建一篇文章，里面是一个多级列表（写法见 levels），“|”是光标。
 * screen 把正文现在的样子写成同样的写法：物体是“图”，前面没有“•”的是普通的段落。
 */
async function outlined(text: string): Promise<{ r: Rig; screen: () => string }> {
  const { r } = await article(levels(text.replace('|', '')));
  const { editor } = r.controller;
  const screen = (): string => {
    const { doc, selection } = editor.state;
    const lines: string[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === 'figure') lines.push('图');
      if (!node.isTextblock) return node.type.name !== 'figure';
      const at = selection.from - pos - 1;
      const line = node.textContent;
      lines.push('•'.repeat(doc.resolve(pos).depth / 2) + (at >= 0 && at <= line.length ? `${line.slice(0, at)}|${line.slice(at)}` : line));
      return false;
    });
    return lines.join(' ');
  };
  for (let at = 1; screen() !== text && at < editor.state.doc.content.size; at++) editor.commands.setTextSelection(at);
  return { r, screen };
}

it('光标在多级列表里：列表从光标处断开，每一项的字、级别都不变，也不多出空的项；上一级的字留在了物体上面的，下面用空着的一项顶着；撤销一步就回去', async () => {
  for (const [before, after] of [
    // 在一项中间
    ['•甲 •乙|丙 •丁', '•甲 •乙 图 •|丙 •丁'],
    ['•甲 ••乙|丙 ••丁 •戊', '•甲 ••乙 图 • ••|丙 ••丁 •戊'],
    ['•甲 ••乙 •••丙|丁 ••戊', '•甲 ••乙 •••丙 图 • •• •••|丁 ••戊'],
    // 在一项开头：放在它前面
    ['•甲 •|乙', '•甲 图 •|乙'],
    ['•甲 ••|乙 ••丙 •丁', '•甲 图 • ••|乙 ••丙 •丁'],
    ['•甲 ••乙 ••|丙', '•甲 ••乙 图 • ••|丙'],
    // 在一项末尾、空着的一项里：放在它后面，光标到下面的空行
    ['•甲| •乙', '•甲 图 | •乙'],
    ['•甲| ••乙', '•甲 图 | • ••乙'],
    ['•甲 ••乙| ••丙', '•甲 ••乙 图 | • ••丙'],
    ['•甲 ••乙| •丙', '•甲 ••乙 图 | •丙'],
    ['•甲 ••| •乙', '•甲 •• 图 | •乙'],
    ['•甲 ••乙|', '•甲 ••乙 图 |'],
  ] as const) {
    const { r, screen } = await outlined(before);
    expect(screen()).toBe(before);
    await insertImage(r, 1);
    expect(screen()).toBe(after);
    r.controller.editor.state.doc.check();
    r.controller.undo();
    expect(screen()).toBe(before);
  }
});

it('多级列表里放表格、聊天记录，拖进来的图片（光标在别处）：一样从那里断开；接着打的字写进表格的第一格、聊天记录的名字里', async () => {
  const { r, screen } = await outlined('•甲 ••乙|丙 ••丁');
  const after = '•甲 ••乙 图 • ••丙 ••丁';
  r.controller.insertTable(1, 2);
  typeText(r.controller, '格子');
  expect(cells(r)).toEqual(['格子', '']);
  expect(screen()).toBe(after);
  r.controller.undo();
  r.controller.undo();
  r.controller.insertChat(['them']);
  typeText(r.controller, '小林');
  expect(blockAt(r, 1).node.textContent).toBe('小林');
  expect(screen()).toBe(after);
  r.controller.undo();
  r.controller.undo();
  caretIn(r, '甲', 0);
  await insertImage(r, 1, rangeOf(r, '乙丙').from + 1);
  expect(screen()).toBe('•甲 ••乙 图 • ••|丙 ••丁');
});

// ---------------------------------------------------------------------------
// 放图片要等一会儿
// ---------------------------------------------------------------------------

/** 编辑器里还有几个“正在放入图片…”的标记（它们是装饰，不在文档里；见 figure.ts 的 markPending）。 */
function pendingMarks(r: Rig): number {
  const state = r.controller.editor.state;
  const plugin = state.plugins.find((p) => (p as unknown as { key: string }).key.startsWith('jpFigure$'));
  return (plugin?.getState(state) as DecorationSet | undefined)?.find().length ?? 0;
}

it('粘贴、拖进来的图片要交给主进程存好：这期间打的字照常，图片放在标记跟着挪到的地方', async () => {
  const { r, screen, stored } = await entry('今天的照片：', '完');
  caretIn(r, '今天的照片：', 6);
  const gate = r.main.gateReply('addImage');
  r.actions.insertImageFiles([new File([png(1)], '截图.png', { type: 'image/png' })]);
  await gate.arrived;
  // 主进程那边还没回话：在标记前面接着打字
  caretIn(r, '今天的照片：', 0);
  typeText(r.controller, '星期六，');
  gate.release();
  await r.main.settle(700); // 图片放好之后，才开始算同步前的那一小会儿
  expect(screen()).toEqual(['p:星期六，今天的照片：', 'image[]', 'p:', 'p:完']);
  expect(stored()).toEqual(screen());
  expect(r.getState().toasts).toEqual([]);
});

it('图片找不到了（“图片缺失”）之后重新放同一张进来：照样放得进去，显示得出来', async () => {
  const { r, id, screen } = await entry('看图');
  const { id: image } = await r.main.session.addImage(png(1));
  const { getImage } = r.main.handlers;
  r.main.handlers.getImage = () => {
    throw new JournalPadError('NOT_FOUND', zh.errors.imageNotFound);
  };
  const { acquireImage } = await import('../../src/renderer/src/editor/images');
  const missing = acquireImage(image);
  expect(await missing.url).toBeNull(); // 页面上那一张显示成“图片缺失”
  r.main.handlers.getImage = getImage!;
  r.actions.insertImageFiles([new File([png(1)], '同一张.png', { type: 'image/png' })]);
  await r.main.settle();
  expect(r.getState().toasts).toEqual([]);
  expect(screen()).toEqual(['p:看图', 'image[]', 'p:']);
  missing.release();
  void id;
});

it('用过一张图片的文章永久删除了、存了盘：页面上留着的它不再作数，再用就是“图片缺失”；别的图片照旧，不重新取', async () => {
  const { r } = await entry('留下的');
  const kept = await insertImage(r, 1);
  const { id } = await entry('要删的');
  const gone = await insertImage(r, 2);
  await r.main.settle();
  const { acquireImage } = await import('../../src/renderer/src/editor/images');
  const fetched = (): number => r.main.log.filter((line) => line.startsWith('> getImage')).length;
  // 两张都显示过：页面上留着
  for (const image of [kept, gone]) {
    const shown = acquireImage(image);
    expect(await shown.url).not.toBeNull();
    shown.release();
  }
  expect(fetched()).toBe(2);
  await r.actions.trashArticle(id);
  r.main.confirmAnswers.push(0);
  await r.actions.purgeArticle(id);
  // 还没存盘，文件里还有它。保存写到一半时又用上了它（粘贴、重做回来的）：正用着的也一样不作数
  const save = r.main.gateReply('save');
  const saving = r.actions.saveFile();
  await save.arrived;
  const pasted = acquireImage(gone);
  expect(await pasted.url).not.toBeNull();
  save.release();
  await saving;
  await r.main.settle();
  expect(await acquireImage(gone).url).toBeNull();
  expect(fetched()).toBe(3);
  expect(await acquireImage(kept).url).not.toBeNull();
  expect(fetched()).toBe(3);
  pasted.release();
});

it('主进程存不下这张图片（磁盘满了）：粘贴的图片不放，说明原因，“正在放入”的标记也不留下', async () => {
  const { r, screen, stored } = await entry('满了');
  r.main.handlers.addImage = () => {
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  };
  r.actions.insertImageFiles([new File([png(1)], '截图.png', { type: 'image/png' })]);
  await r.main.settle();
  expect(screen()).toEqual(['p:满了']);
  expect(stored()).toEqual(screen());
  expect(r.getState().toasts.map((x) => x.message)).toContain(zh.figure.failed('截图.png', zh.errors.fs.ENOSPC));
  expect(pendingMarks(r)).toBe(0);
  // 什么都没放进来，撤销一步撤的就是之前打的字
  r.controller.undo();
  expect(screen()).toEqual(['p:']);
});

it('放图片期间换了一篇文章：哪一篇都不放，说一声；回到原来那篇也不会还留着标记', async () => {
  const { r, id, screen } = await entry('第一篇');
  const second = await entry('第二篇');
  await r.actions.selectArticle(id);
  // 图片存好了，但解码（量大小）很慢：这期间换到第二篇
  let decoded!: () => void;
  fake.__jpImageDecode = new Promise<void>((res) => (decoded = res));
  r.actions.insertImageFiles([new File([png(1)], 'a.png', { type: 'image/png' })]);
  await r.actions.selectArticle(second.id);
  decoded();
  await r.main.settle();
  expect(second.screen()).toEqual(['p:第二篇']);
  expect(r.getState().toasts.map((t) => t.message)).toContain('图片没有放进去：已经换了一篇文章');
  await r.actions.selectArticle(id);
  expect(screen()).toEqual(['p:第一篇']);
  expect(r.controller.editor.state.doc.textContent).toBe('第一篇');
  expect(pendingMarks(r)).toBe(0);
  expect(outline(r.main.vault.getDoc(id))).toEqual(['p:第一篇']);
  expect(outline(r.main.vault.getDoc(second.id))).toEqual(['p:第二篇']);
});

it('放图片期间去别的文章转了一圈又回来：图片也不放（不会突然出现在光标处），说一声', async () => {
  const { r, id, screen } = await entry('第一篇');
  const second = await entry('第二篇');
  await r.actions.selectArticle(id);
  let decoded!: () => void;
  fake.__jpImageDecode = new Promise<void>((res) => (decoded = res));
  r.actions.insertImageFiles([new File([png(1)], 'a.png', { type: 'image/png' })]);
  await r.actions.selectArticle(second.id);
  await r.actions.selectArticle(id);
  decoded();
  await r.main.settle();
  expect(screen()).toEqual(['p:第一篇']);
  expect(r.getState().toasts.map((t) => t.message)).toContain('图片没有放进去：已经换了一篇文章');
  expect(outline(r.main.vault.getDoc(id))).toEqual(['p:第一篇']);
});

it('点了别的文章、它的内容还在路上时图片到了：屏幕上还是原来那篇，图片放进原来那篇，交给主进程', async () => {
  const { r, id, screen } = await entry('第一篇');
  const second = await entry('第二篇');
  await r.actions.selectArticle(id);
  let decoded!: () => void;
  fake.__jpImageDecode = new Promise<void>((res) => (decoded = res));
  r.actions.insertImageFiles([new File([png(1)], 'a.png', { type: 'image/png' })]);
  await r.main.settle();
  const opening = r.main.gateReply('getArticle');
  const switching = r.actions.selectArticle(second.id);
  await opening.arrived;
  decoded();
  // 第二篇的内容扣在路上（等主进程静下来会一直等下去）：等图片放好就行
  await vi.waitFor(() => expect(screen()).toEqual(['p:第一篇', 'image[]', 'p:']));
  expect(r.controller.articleId).toBe(id);
  opening.release();
  await switching;
  await r.main.settle();
  expect(r.controller.articleId).toBe(second.id);
  expect(outline(r.main.vault.getDoc(id))).toEqual(['p:第一篇', 'image[]', 'p:']);
  expect(r.getState().toasts).toEqual([]);
  await r.actions.selectArticle(id);
  expect(screen()).toEqual(['p:第一篇', 'image[]', 'p:']);
});

it('放图片期间放弃了全部修改（内容整个换掉了）：图片不放，什么都不说——不说图片坏了，也不说换了文章', async () => {
  const { r, id, screen } = await entry('存过的');
  await r.actions.saveFile();
  typeText(r.controller, '，没存的');
  await r.main.settle();
  const messages = (): string[] => r.getState().toasts.map((x) => x.message);

  // ① 问“放弃修改？”的请求刚发出去，就粘贴了一张图片：图片交给了主进程，正在取回来量大小时，内容整个换掉了
  r.main.confirmAnswers.push(0);
  const reverting = r.actions.revertFile();
  r.actions.insertImageFiles([new File([png(1)], 'a.png', { type: 'image/png' })]);
  await reverting;
  await r.main.settle();
  expect(screen()).toEqual(['p:存过的']);
  expect(messages().filter((m) => m.includes('a.png') || m.includes('图片'))).toEqual([]);
  expect(pendingMarks(r)).toBe(0);

  // ② 图片正在解码（很慢）时放弃修改
  typeText(r.controller, '，又写的');
  await r.main.settle();
  let decoded!: () => void;
  fake.__jpImageDecode = new Promise<void>((res) => (decoded = res));
  r.actions.insertImageFiles([new File([png(2)], 'b.png', { type: 'image/png' })]);
  await r.main.settle();
  r.main.confirmAnswers.push(0);
  await r.actions.revertFile();
  decoded();
  await r.main.settle();
  expect(screen()).toEqual(['p:存过的']);
  expect(outline(r.main.vault.getDoc(id))).toEqual(['p:存过的']);
  expect(messages().filter((m) => m.includes('b.png') || m.includes('图片'))).toEqual([]);
  expect(pendingMarks(r)).toBe(0);
});

it('放图片期间这篇文章进了回收站（变成只读）：不放', async () => {
  const { r, id, screen } = await entry('要删的');
  let decoded!: () => void;
  fake.__jpImageDecode = new Promise<void>((res) => (decoded = res));
  const token = r.controller.beginInsert();
  expect(token).not.toBeNull();
  r.controller.setEditable(false);
  decoded();
  expect(r.controller.finishInsert(token!, [{ id: (await r.main.session.addImage(png(1))).id, width: 1, height: 1 }])).toBe('readonly');
  expect(screen()).toEqual(['p:要删的']);
  void id;
});

/** 正文里的图片，按先后（它们在文件里的 id）。 */
const imagesIn = (r: Rig): string[] => ((r.controller.editor.getJSON() as DocJson).content ?? []).flatMap((n) => (n.type === 'figure' ? [String(n.content?.[0]?.attrs?.src)] : []));

it('图片还没放好，主进程就来收最后的修改（要关文件了）：手上的字先交；等图片放进正文、也交出来，才回话', async () => {
  const { r, id, screen } = await entry('看图');
  let decoded!: () => void;
  fake.__jpImageDecode = new Promise<void>((res) => (decoded = res));
  r.actions.insertImageFiles([new File([png(1)], 'a.png', { type: 'image/png' })]);
  await r.main.settle(); // 图片存好了，正在解码（很慢）
  typeText(r.controller, '刚打的字');
  let answered = false;
  const flushing = r.main.requestFlush().then(() => (answered = true));
  await vi.waitFor(() => expect(r.main.text(id)).toBe('看图刚打的字')); // 字不用等图片
  await r.main.settle(60);
  // 以前：这时已经回话了。主进程看看没有别的修改，就把文件关了，那张图片再也没有下文
  expect(answered).toBe(false);
  decoded();
  await flushing;
  expect(screen()).toEqual(['p:看图', 'image[]', 'p:刚打的字']); // 图片放在当初的标记那儿
  expect(outline(r.main.vault.getDoc(id))).toEqual(screen()); // 图片一放进去就是未保存的修改：主进程会照常询问
  expect(r.main.vault.isDirty).toBe(true);
});

it('同一个地方先后放了两次图片，后一次的先好：正文里还是先放的在前；前一次没放成，也不耽误后一次', async () => {
  const { r, screen } = await entry('看图', '');
  const [first, second, third] = await Promise.all([1, 2, 3].map(async (n) => (await r.main.session.addImage(png(n))).id));
  let decoded!: () => void;
  fake.__jpImageDecode = new Promise<void>((res) => (decoded = res));
  r.actions.insertImageFiles([new File([png(1)], 'a.png', { type: 'image/png' })]);
  await r.main.settle(); // 第一张正在解码（很慢）
  fake.__jpImageDecode = null;
  r.actions.insertImageFiles([new File([png(2)], 'b.png', { type: 'image/png' })]);
  await r.main.settle(); // 第二张这就好了
  decoded();
  await r.main.settle();
  expect(imagesIn(r)).toEqual([first, second]); // 以前：后好的那张放在空行上面，先放的那张跟着空行到了它下面
  r.controller.undo();
  r.controller.undo();
  expect(screen()).toEqual(['p:看图', 'p:']);

  // 前一次的那张主进程存了半天、最后没存成；后一次的照放
  const { addImage } = r.main.handlers;
  let full!: () => void;
  const slow = new Promise<void>((res) => (full = res));
  r.main.handlers.addImage = async () => {
    await slow;
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  };
  r.actions.insertImageFiles([new File([png(1)], '存不下.png', { type: 'image/png' })]);
  await r.main.waitArrival('addImage');
  r.main.handlers.addImage = addImage!;
  r.actions.insertImageFiles([new File([png(3)], 'c.png', { type: 'image/png' })]);
  full();
  await r.main.settle();
  expect(imagesIn(r)).toEqual([third]);
  expect(r.getState().toasts.map((t) => t.message)).toEqual([zh.figure.failed('存不下.png', zh.errors.fs.ENOSPC)]);
  expect(pendingMarks(r)).toBe(0);
});

it('“插入图片”对话框选了好几张：出问题的那张说一声，别的照放，一起是一步撤销；取消就什么都不放', async () => {
  const { r, screen, stored } = await entry('看图');
  r.main.imageChoices.push([
    { name: 'a.png', bytes: png(1) },
    { name: '笔记.txt', bytes: new Uint8Array(Buffer.from('不是图片')) },
    { name: 'b.png', bytes: png(2) },
  ]);
  await r.actions.insertImage();
  expect(screen()).toEqual(['p:看图', 'image[]', 'image[]', 'p:']);
  expect(r.getState().toasts.map((t) => t.message).join()).toContain('“笔记.txt”没有放进来');
  r.controller.undo();
  expect(screen()).toEqual(['p:看图']);
  r.controller.redo();
  await r.main.settle();
  expect(stored()).toEqual(screen());

  await r.actions.insertImage(); // 对话框里点了取消
  expect(screen()).toEqual(['p:看图', 'image[]', 'image[]', 'p:']);
  expect(r.controller.editor.state.doc.textContent).not.toContain('正在放入');
});

it('图片读不出来（坏了）：说一声，不放', async () => {
  const { r, screen } = await entry('看图');
  (globalThis as { __jpImageSize?: unknown }).__jpImageSize = null;
  r.actions.insertImageFiles([new File([png(1)], '坏的.png', { type: 'image/png' })]);
  await r.main.settle();
  expect(screen()).toEqual(['p:看图']);
  expect(r.getState().toasts.map((t) => t.message)).toContain('“坏的.png”没有放进来：这张图片读不出来（文件可能已损坏）');
});

// ---------------------------------------------------------------------------
// 对齐
// ---------------------------------------------------------------------------

it('对齐：选中物体、光标在题注里，改的是物体（两端对齐不算）；全选时物体也跟着；工具栏亮的是物体的对齐方式', async () => {
  const { r } = await entry('正文');
  await insertImage(r, 1);
  const doc = (): import('@tiptap/pm/model').Node => r.controller.editor.state.doc;
  const figAlign = (): unknown => doc().child(1).attrs.align;
  const selectFigure = (): void => r.controller.editor.view.dispatch(r.controller.editor.state.tr.setSelection(NodeSelection.create(doc(), doc().child(0).nodeSize)));

  selectFigure();
  expect((await snapshot(r)).align).toBe('center');
  r.controller.setAlign('left');
  expect(figAlign()).toBe('left');
  expect(doc().child(0).attrs.textAlign).toBe(DEFAULT_ALIGN); // 别的段落不动
  r.controller.setAlign('justify');
  expect(figAlign()).toBe('left');
  expect((await snapshot(r)).figure).toMatchObject({ kind: 'image', align: 'left', selected: true });

  // 光标在题注里
  r.controller.editor.commands.setTextSelection(doc().child(0).nodeSize + doc().child(1).nodeSize - 2);
  expect((await snapshot(r)).figure).toMatchObject({ caption: true, selected: false });
  r.controller.setAlign('right');
  expect(figAlign()).toBe('right');

  // 全选：段落和物体都改
  r.controller.editor.commands.selectAll();
  r.controller.setAlign('center');
  expect(figAlign()).toBe('center');
  expect(doc().child(0).attrs.textAlign).toBe('center');
  expect((await snapshot(r)).align).toBe('center');
});

// ---------------------------------------------------------------------------
// 表格
// ---------------------------------------------------------------------------

it('插表格：几行几列，第一行是标题行，光标在第一格；同步给主进程的就是这个样子', async () => {
  const { r, screen, stored } = await entry('一周的安排');
  r.controller.insertTable(3, 4);
  expect(screen()).toEqual(['p:一周的安排', 'table3x4[]', 'p:']);
  typeText(r.controller, '日期');
  const { node } = tableAt(r);
  expect(node.child(0).child(0).type.name).toBe('tableHeader');
  expect(node.child(0).child(0).textContent).toBe('日期');
  expect(node.child(1).child(0).type.name).toBe('tableCell');
  expect((await snapshot(r)).table).toMatchObject({ header: true, merge: false, split: false, deleteRow: true, deleteColumn: true });
  await r.main.settle();
  expect(stored()).toEqual(screen());
});

it('加行照着上下的格子对齐，加列照着左右的；列宽：新的一列和旁边那列一样宽（各列按比例让出地方），删掉的那列让出来；每样操作一步撤销', async () => {
  const { r } = await entry('');
  r.controller.insertTable(2, 3);
  // 第二行三格：左、中、右
  ['left', 'center', 'right'].forEach((align, col) => {
    intoCell(r, 1, col);
    r.controller.setAlign(align as 'left');
  });
  const { pos } = tableAt(r);
  r.controller.editor.view.dispatch(r.controller.editor.state.tr.setNodeAttribute(pos, 'widths', [20, 30, 50]));

  intoCell(r, 1, 1);
  expect(r.controller.tableCommand('rowBelow')).toBe(true);
  expect(cellAligns(r)[2]).toEqual(['left', 'center', 'right']);

  intoCell(r, 2, 2);
  expect(r.controller.tableCommand('columnLeft')).toBe(true);
  expect(cellAligns(r).map((row) => row[2])).toEqual([DEFAULT_ALIGN, 'center', 'center']);
  expect(tableAt(r).node.attrs.widths).toEqual([13.3, 20, 33.3, 33.3]);

  intoCell(r, 0, 0);
  expect(r.controller.tableCommand('deleteColumn')).toBe(true);
  expect(tableAt(r).node.attrs.widths).toEqual([23.1, 38.5, 38.5]);

  r.controller.undo();
  expect(tableAt(r).map.width).toBe(4);
  r.controller.undo();
  expect(tableAt(r).map.width).toBe(3);
  r.controller.undo();
  expect(tableAt(r).map.height).toBe(2);
});

it('删行删列删到只剩一行（一列）就不让再删；合并、拆分、标题行开关；删除表格连同题注一起', async () => {
  const { r, screen } = await entry('前面');
  r.controller.insertTable(1, 2);
  intoCell(r, 0, 0);
  expect((await snapshot(r)).table).toMatchObject({ deleteRow: false, deleteColumn: true });
  expect(r.controller.tableCommand('deleteRow')).toBe(false);
  r.controller.tableCommand('rowBelow');
  r.controller.tableCommand('rowBelow');
  expect(tableAt(r).map.height).toBe(3);

  // 合并第二、三行的第一格
  const view = r.controller.editor.view;
  view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cellPos(r, 1, 0), cellPos(r, 2, 0))));
  expect((await snapshot(r)).table?.merge).toBe(true);
  expect(r.controller.tableCommand('merge')).toBe(true);
  expect(tableAt(r).node.child(1).child(0).attrs.rowspan).toBe(2);
  intoCell(r, 1, 0);
  expect((await snapshot(r)).table?.split).toBe(true);
  expect(r.controller.tableCommand('split')).toBe(true);
  expect(tableAt(r).node.child(1).child(0).attrs.rowspan).toBe(1);

  expect(r.controller.tableCommand('headerRow')).toBe(true);
  expect(tableAt(r).node.child(0).child(0).type.name).toBe('tableCell');
  expect((await snapshot(r)).table?.header).toBe(false);

  expect(r.controller.tableCommand('deleteTable')).toBe(true);
  expect(screen()).toEqual(['p:前面', 'p:']);
});

// ---------------------------------------------------------------------------
// 同步、字数、空白草稿、只读
// ---------------------------------------------------------------------------

it('字数、纯文本：图片不计，题注和格子里的字照算；界面数的和主进程存的一样', async () => {
  const { r, id } = await entry('前言');
  await insertImage(r, 1);
  r.controller.editor.commands.setTextSelection(rangeOf(r, '前言').to + 1 + r.controller.editor.state.doc.child(1).nodeSize - 2);
  typeText(r.controller, '海边');
  const end = r.controller.editor.state.doc.content.size - 1;
  r.controller.editor.commands.setTextSelection(end);
  r.controller.insertTable(1, 2);
  typeText(r.controller, 'one');
  await r.main.settle();
  const text = docToText(r.main.vault.getDoc(id));
  // 前言；图片（一个占位符）；它的题注；表格的两格（第二格空着）、表格空着的题注；最后的空行
  expect(text).toBe(`前言\n${String.fromCharCode(0xfffc)}\n海边\none\n\n\n`);
  expect((await snapshot(r)).words).toBe(countText(text).words);
  expect(r.main.vault.getMeta(id).words).toBe(5);
});

it('只放了一个空表格（或者一张图片）的新文章不是空白草稿：离开它也不会被清掉', async () => {
  const { r, id } = await entry();
  r.controller.insertTable(2, 2);
  const other = await entry('别的');
  await r.main.settle();
  expect(r.main.vault.hasArticle(id)).toBe(true);
  await r.actions.selectArticle(id);
  expect(outline(r.main.vault.getDoc(id))).toEqual(['table2x2[]', 'p:']);
  void other;
});

it('回收站里的文章：放不进图片、表格，表格也改不了；选中的图片照样能另存为', async () => {
  const { r, id, screen } = await entry('有图有表');
  const src = await insertImage(r, 1);
  r.controller.insertTable(1, 1);
  await r.main.settle();
  await r.actions.trashArticle(id);
  await r.actions.setNav({ kind: 'trash' });
  await r.actions.selectArticle(id);
  const before = screen();
  expect(r.controller.beginInsert()).toBeNull();
  r.controller.insertTable(2, 2);
  intoCell(r, 0, 0);
  expect(r.controller.tableCommand('rowBelow')).toBe(false);
  expect(screen()).toEqual(before);

  const view = r.controller.editor.view;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, view.state.doc.child(0).nodeSize)));
  expect(r.controller.selectedImage()).toBe(src);
  await r.actions.saveSelectedImage();
  expect(r.main.savedImages).toEqual([src]);
});
