/**
 * 字的颜色和底色（见 editor/color.ts）：设上、换掉、去掉，工具栏上显示什么，和格式刷、粘贴、清除格式、只读、撤销在一起时怎样，
 * 以及别处来的颜色认成哪一种。菜单、真实页面上的样子（深浅两种界面、连着几行的底色）、剪贴板见 tests/e2e/color.e2e.ts。
 */

import { Fragment, Slice } from '@tiptap/pm/model';
import { afterEach, describe, expect, it } from 'vitest';
import { COLOR_NAMES, COLORS, nearestColor, type ColorMark } from '../../src/renderer/src/editor/color';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, caretIn, copyPaste, fromWeb, paste, pasteRich, press, select, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 一篇新文章，写着这一段字。look：正文的大样，见下面。 */
async function open(text: string) {
  const r = (rig = await bootRenderer());
  await r.actions.newArticle();
  const id = r.current();
  typeText(r.controller, text);
  r.controller.closeUndoGroup();
  return { r, id, look: () => look(r.controller.editor.getJSON() as DocJson) };
}

/** 一段一条。有颜色的写成 字(red)，有底色的写成 [字]yellow，加粗的写成 *字*。 */
function look(node: DocJson): string[] {
  if (node.type !== 'paragraph') return (node.content ?? []).flatMap(look);
  const runs = (node.content ?? []).map(({ text, marks = [] }) => {
    const color = (type: ColorMark): unknown => marks.find((m) => m.type === type)?.attrs?.color;
    let out = text ?? '⏎';
    if (marks.some((m) => m.type === 'bold')) out = `*${out}*`;
    if (color('textColor')) out += `(${String(color('textColor'))})`;
    return color('highlight') ? `[${out}]${String(color('highlight'))}` : out;
  });
  return [runs.join('')];
}

/** 工具栏上显示的字的颜色、底色。 */
async function shown(r: Rig): Promise<unknown[]> {
  await Promise.resolve(); // 界面的状态在微任务里更新
  const { textColor, highlight } = r.controller.getSnapshot();
  return [textColor, highlight];
}

it('选中的字换颜色、换底色：两样互不相干，也不动别的格式；各处不一样时工具栏上是 mixed；改回默认就什么都不剩；每一次是撤销的一步', async () => {
  const { r, id, look } = await open('甲乙丙丁');
  const { controller, main } = r;
  select(r, '乙丙');
  controller.toggle('bold');
  controller.setColor('textColor', 'red');
  controller.setColor('highlight', 'yellow');
  expect(look()).toEqual(['甲[*乙丙*(red)]yellow丁']);
  expect(await shown(r)).toEqual(['red', 'yellow']);
  await main.settle();
  expect(main.vault.getDoc(id).content![0]!.content![1]!.marks).toEqual([
    { type: 'textColor', attrs: { color: 'red' } },
    { type: 'highlight', attrs: { color: 'yellow' } },
    { type: 'bold' },
  ]);

  controller.closeUndoGroup();
  select(r, '甲乙');
  expect(await shown(r)).toEqual(['mixed', 'mixed']);
  controller.setColor('textColor', 'blue'); // 换掉原来的红，底色不动
  expect(look()).toEqual(['甲(blue)[*乙*(blue)]yellow[*丙*(red)]yellow丁']);
  expect(await shown(r)).toEqual(['blue', 'mixed']);
  controller.undo();
  expect(look()).toEqual(['甲[*乙丙*(red)]yellow丁']);
  controller.redo();

  controller.editor.commands.selectAll();
  controller.setColor('highlight', null);
  expect(look()).toEqual(['甲(blue)*乙*(blue)*丙*(red)丁']);
  controller.setColor('textColor', null);
  expect(look()).toEqual(['甲*乙丙*丁']);
  expect(await shown(r)).toEqual([null, null]);
  expect(main.reported).toEqual([]);
});

it('没有选区：换的是接下来打的字，文档不动；回车之后接着用；改回默认，接着打的就是普通的字', async () => {
  const { r, look } = await open('前面');
  const { controller, main } = r;
  await main.settle();
  const calls = main.log.length;
  controller.setColor('textColor', 'green');
  controller.setColor('highlight', 'gray');
  expect(await shown(r)).toEqual(['green', 'gray']);
  await main.settle();
  expect(look()).toEqual(['前面']);
  expect(main.log.length).toBe(calls);

  typeText(controller, '绿字');
  press(r, 'Enter');
  typeText(controller, '下一段');
  controller.setColor('highlight', null);
  typeText(controller, '没有底');
  controller.setColor('textColor', null);
  typeText(controller, '普通');
  expect(look()).toEqual(['前面[绿字(green)]gray', '[下一段(green)]gray没有底(green)普通']);
});

it('清除格式连颜色、底色一起去掉；本来就没有的，再选“默认”不留痕迹；只读的文章改不了', async () => {
  const { r, id, look } = await open('甲乙丙丁');
  const { controller, main, actions } = r;
  select(r, '乙丙');
  controller.setColor('textColor', 'purple');
  controller.setColor('highlight', 'orange');
  controller.clearFormat();
  expect(look()).toEqual(['甲乙丙丁']);

  controller.setColor('highlight', 'orange');
  await actions.saveFile();
  await main.settle();
  const calls = main.log.length;
  controller.setColor('highlight', 'orange'); // 本来就是
  select(r, '丁');
  controller.setColor('highlight', null); // 本来就没有
  controller.setColor('textColor', null);
  await main.settle();
  expect(main.vault.isDirty).toBe(false);
  expect(main.log.length).toBe(calls);

  await actions.trashArticle(id);
  await actions.openFromList(id);
  select(r, '乙丙');
  controller.setColor('textColor', 'red');
  controller.setColor('highlight', null);
  expect(look()).toEqual(['甲[乙丙]orange丁']);
  expect(main.reported).toEqual([]);
});

it('格式刷带着颜色和底色走：样板有的刷上去，样板没有的刷掉；“复制格式 / 粘贴格式”是同一份', async () => {
  const { r, look } = await open('样板，目标，普通');
  const { controller } = r;
  /** 拿着刷子拖过一段文字。 */
  const brush = (needle: string): void => {
    controller.painterPress();
    select(r, needle);
    controller.painterRelease();
  };
  select(r, '样板');
  controller.setColor('textColor', 'red');
  controller.setColor('highlight', 'yellow');
  select(r, '目标');
  controller.setColor('textColor', 'blue');
  controller.toggle('bold');

  select(r, '样板');
  controller.startPainter('once');
  brush('目标');
  expect(look()).toEqual(['[样板(red)]yellow，[目标(red)]yellow，普通']); // 原来的蓝色、加粗换掉了
  controller.undo();
  expect(look()).toEqual(['[样板(red)]yellow，*目标*(blue)，普通']);

  select(r, '目标');
  controller.copyFormat();
  select(r, '样板');
  controller.pasteFormat();
  expect(look()).toEqual(['*样板*(blue)，*目标*(blue)，普通']); // 样板没有底色：刷过的也没有了

  // 从普通的字上取：刷过的颜色都没了。点一下，刷的是那个词
  select(r, '普通');
  controller.startPainter('once');
  controller.painterPress();
  caretIn(r, '目标', 1);
  controller.painterRelease();
  expect(look()).toEqual(['*样板*(blue)，目标，普通']);
});

it('粘贴：默认不带颜色，跟着粘贴处的；改成带格式就是原来的颜色', async () => {
  const { r, look } = await open('红字，普通');
  const { controller } = r;
  select(r, '红字');
  controller.setColor('textColor', 'red');
  controller.setColor('highlight', 'gray');
  copyPaste(r, () => caretIn(r, '普通', 2));
  expect(look()).toEqual(['[红字(red)]gray，普通红字']);
  controller.setPasteStyle('rich');
  expect(look()).toEqual(['[红字(red)]gray，普通[红字(red)]gray']);

  const { schema } = controller.editor;
  const web = Slice.maxOpen(Fragment.from(schema.nodes.paragraph!.create(null, schema.text('网页', [schema.marks.textColor!.create({ color: 'blue' })]))));
  caretIn(r, '红字', 1);
  paste(r, web, fromWeb('网页'));
  expect(look()).toEqual(['[红网页字(red)]gray，普通[红字(red)]gray']);
  controller.undo();
  pasteRich(r, web, fromWeb('网页'));
  expect(look()).toEqual(['[红(red)]gray网页(blue)[字(red)]gray，普通[红字(red)]gray']);
});

describe('别处来的颜色认成哪一种', () => {
  /** '#c9372c' → 201, 55, 44 */
  const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  const as = (mark: ColorMark, ...colors: string[]) => colors.map((hex) => nearestColor(mark, ...rgb(hex)));

  it('自己的每一种，复制出去再粘贴回来，还是它', () => {
    for (const name of COLOR_NAMES) {
      expect(as('textColor', COLORS[name].textColor)).toEqual([name]);
      const [r, g, b] = rgb(COLORS[name].highlight).map((c) => Math.round(255 - (255 - c) * 0.3)); // 复制出去的是盖在白纸上的样子
      expect(nearestColor('highlight', r!, g!, b!)).toBe(name);
    }
  });

  it('网页、Word 里常见的颜色', () => {
    // Word 的标准色：深红、红、橙（其实是金黄）、黄、浅绿、绿、浅蓝、蓝、深蓝、紫
    const word = ['#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0', '#0070c0', '#002060', '#7030a0'];
    const names = ['red', 'red', 'yellow', 'yellow', 'green', 'green', 'blue', 'blue', 'blue', 'purple'];
    expect(as('textColor', ...word)).toEqual(names);
    expect(as('highlight', ...word)).toEqual(names);
    // 粉、玫红、棕、青
    expect(as('textColor', '#ff69b4', '#e91e63', '#8b4513', '#008080')).toEqual(['red', 'red', 'orange', 'blue']);
    // 浅浅的底色：提示框、代码
    expect(as('highlight', '#fff3cd', '#d4edda', '#f8d7da', '#e3f2fd', '#ffffcc')).toEqual(['yellow', 'green', 'red', 'blue', 'yellow']);
    expect(as('highlight', '#dddddd', '#c0c0c0')).toEqual(['gray', 'gray']);
    expect(as('textColor', '#666666', '#999999', '#64748b')).toEqual(['gray', 'gray', 'gray']);
  });

  it('正文自己的颜色不算：近黑的字、白的底，深色网页上近白的字、近黑的底', () => {
    const black = ['#000000', '#333333', '#1f2328', '#2c3e50', '#1e293b'];
    const white = ['#ffffff', '#f6f8fa', '#fafafa', '#e6edf3'];
    expect(new Set([...as('textColor', ...black, ...white), ...as('highlight', ...black, '#ffffff', '#f6f8fa', '#fafafa')])).toEqual(new Set([null]));
  });
});
