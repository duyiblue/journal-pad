import { Fragment, Slice, type Mark, type Node as PMNode } from '@tiptap/pm/model';
import { afterEach, expect, it } from 'vitest';
import { BUNDLED_FONTS } from '../../src/renderer/src/editor/fonts';
import { DEFAULT_ALIGN } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, caretIn, press, select, selectAllText, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 每一段（列表里的也算）：[文字, 对齐方式]。 */
function paragraphs(node: DocJson): [string, unknown][] {
  if (node.type === 'paragraph') return [[(node.content ?? []).map((t) => t.text ?? '').join(''), node.attrs?.textAlign]];
  return (node.content ?? []).flatMap(paragraphs);
}

const J = DEFAULT_ALIGN;

it('对齐方式：每一段都明确是四种之一，新建的第一段是默认对齐状态；按什么就是什么', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  const stored = () => paragraphs(main.vault.getDoc(a)).map(([, align]) => align);
  /** 工具栏上亮的那个对齐按钮。 */
  const shown = async () => {
    await Promise.resolve(); // 工具栏的状态在微任务里更新
    return controller.getSnapshot().align;
  };

  expect(stored()).toEqual([J]);
  expect(await shown()).toBe(J);
  typeText(controller, '第一段');
  controller.editor.commands.splitBlock();
  typeText(controller, '第二段');
  await main.settle();
  expect(stored()).toEqual([J, J]); // 另起的一段跟着上一段

  controller.setAlign('left'); // 光标在第二段
  await main.settle();
  expect(stored()).toEqual([J, 'left']);
  expect(await shown()).toBe('left');

  controller.editor.commands.selectAll();
  expect(await shown()).toBeNull(); // 一段两端对齐、一段左对齐

  controller.setAlign('center');
  controller.setAlign('center'); // 再按一次还是居中，不会变回别的
  await main.settle();
  expect(stored()).toEqual(['center', 'center']);
  expect(await shown()).toBe('center');

  controller.setAlign('justify');
  await main.settle();
  expect(stored()).toEqual(['justify', 'justify']);

  controller.setAlign('right');
  controller.clearFormat(); // 清除格式：回到默认对齐状态
  await main.settle();
  expect(stored()).toEqual([J, J]);
  expect(main.reported).toEqual([]);
});

it('粘贴进来的段落：写明了对齐方式的保持原样；没写的跟粘贴处那一段一样（列表里的也是）；撤销一次就回去', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '甲乙');
  controller.setAlign('left');
  await main.settle();

  const { schema } = controller.editor;
  /** 一段文字；不给对齐方式就是“没写”（像纯文本、大多数网页那样）。 */
  const para = (text: string, textAlign?: string): PMNode =>
    schema.nodes.paragraph!.create(textAlign ? { textAlign } : null, text ? schema.text(text) : null);
  /** 像 ProseMirror 处理粘贴那样：先经过各插件的 transformPasted，再放到选区上。 */
  const paste = async (slice: Slice) => {
    const view = controller.editor.view;
    for (const plugin of view.state.plugins) {
      const transform = plugin.props.transformPasted;
      if (transform) slice = transform.call(plugin, slice, view, false);
    }
    view.dispatch(view.state.tr.replaceSelection(slice).setMeta('paste', true).setMeta('uiEvent', 'paste'));
    await main.settle();
  };
  const lines = (...paras: PMNode[]) => new Slice(Fragment.from(paras), 1, 1);
  const stored = () => paragraphs(main.vault.getDoc(a));

  // 在左对齐的“甲乙”中间粘贴三行纯文本：新出来的两段、原来那段的后半截，都还是左对齐
  controller.editor.commands.setTextSelection(2);
  await paste(lines(para('一'), para('二'), para('三')));
  expect(stored()).toEqual([['甲一', 'left'], ['二', 'left'], ['三乙', 'left']]);
  controller.undo();
  await main.settle();
  expect(stored()).toEqual([['甲乙', 'left']]);
  controller.redo();
  await main.settle();
  expect(stored()).toEqual([['甲一', 'left'], ['二', 'left'], ['三乙', 'left']]);

  // 写明了对齐方式的（比如从这个软件里复制的两端对齐段落）保持原样
  controller.editor.commands.setTextSelection(6); // “二”的末尾
  await paste(lines(para('四', 'justify'), para('五', 'justify'), para('六', 'justify')));
  expect(stored()).toEqual([['甲一', 'left'], ['二四', 'left'], ['五', 'justify'], ['六', 'justify'], ['三乙', 'left']]);

  // 列表里的段落也跟着粘贴处
  const { bulletList, listItem } = schema.nodes;
  controller.editor.commands.setTextSelection(3); // “甲一”的末尾
  await paste(new Slice(Fragment.from([para('七'), bulletList!.create(null, listItem!.create(null, para('项')))]), 1, 0));
  expect(stored().slice(0, 3)).toEqual([['甲一七', 'left'], ['项', 'left'], ['二四', 'left']]);

  // 粘到一个空段落里：粘进来的段落就是它们自己的对齐方式
  await actions.newArticle();
  const b = rig.current();
  controller.setAlign('left');
  await paste(lines(para('A', 'justify'), para('B', 'justify')));
  expect(paragraphs(main.vault.getDoc(b))).toEqual([['A', 'justify'], ['B', 'justify']]);
  expect(main.reported).toEqual([]);
});

it('编辑命令偶尔生成的段落（没带对齐方式）：跟它前面那一段一样，最前面的用默认对齐状态', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '甲');
  controller.setAlign('center');
  const end = controller.editor.state.doc.content.size;
  controller.editor.commands.insertContentAt(end, { type: 'paragraph', content: [{ type: 'text', text: '乙' }] });
  controller.editor.commands.insertContentAt(0, { type: 'paragraph', content: [{ type: 'text', text: '丙' }] });
  await main.settle();
  expect(paragraphs(main.vault.getDoc(a))).toEqual([['丙', J], ['甲', 'center'], ['乙', 'center']]);
  expect(main.reported).toEqual([]);
});

// ---------------------------------------------------------------------------
// 选中了全部文字，正文里又一个字都没有
// ---------------------------------------------------------------------------

/** 新建一篇文章。look：正文的大样，一段写成“文字:对齐方式”，列表写成 ul[…]、ol[…]。 */
async function blank(): Promise<{ r: Rig; look: () => string }> {
  const r = (rig ??= await bootRenderer());
  await r.actions.newArticle();
  const sketch = ({ type, attrs, content = [] }: DocJson): string => {
    if (type === 'paragraph') return `${content.map((t) => t.text ?? '').join('')}:${attrs?.textAlign}`;
    const inside = content.map(sketch).join(' ');
    return type === 'bulletList' ? `ul[${inside}]` : type === 'orderedList' ? `ol[${inside}]` : inside;
  };
  return { r, look: () => sketch(r.controller.editor.getJSON() as DocJson) };
}

it('两个空段落都选上：点居中就居中，点列表就成列表，再点就变回段落，清除格式回到默认对齐；各是一步撤销', async () => {
  const { r, look } = await blank();
  const { controller } = r;
  press(r, 'Enter');
  selectAllText(r);
  const steps: [() => void, string][] = [
    [() => controller.setAlign('center'), ':center :center'],
    [() => controller.toggle('bulletList'), 'ul[:center :center]'],
    [() => controller.toggle('orderedList'), 'ol[:center :center]'],
    [() => controller.setAlign('right'), 'ol[:right :right]'],
    [() => controller.toggle('orderedList'), ':right :right'],
    [() => controller.clearFormat(), `:${J} :${J}`],
  ];
  const seen: string[] = [];
  for (const [step, after] of steps) {
    controller.closeUndoGroup();
    seen.push(look());
    step();
    expect(look()).toBe(after);
  }
  for (const before of seen.reverse()) {
    controller.undo();
    expect(look()).toBe(before);
  }
});

it('选中全部文字再删除：不留下空的列表、空的居中段落，只剩一个普通的空段落；撤销一步就回去', async () => {
  for (const [first, second] of [['甲', '乙'], ['', '']] as const) {
    const { r, look } = await blank();
    const { controller } = r;
    typeText(controller, first);
    press(r, 'Enter');
    typeText(controller, second);
    controller.editor.commands.selectAll();
    controller.setAlign('center');
    controller.toggle('bulletList');
    controller.closeUndoGroup();
    selectAllText(r);
    press(r, 'Backspace');
    expect(look()).toBe(`:${J}`);
    controller.undo();
    expect(look()).toBe(`ul[${first}:center ${second}:center]`);
  }
});

it('选中全部文字再撤销、重做：回到的就是当时的样子，空的列表、居中都还在；撤销到底、重做到底都不出错', async () => {
  const { r, look } = await blank();
  const { controller } = r;
  const steps = [
    () => controller.setAlign('center'),
    () => controller.toggle('bulletList'),
    () => typeText(controller, '甲'),
    () => controller.editor.commands.deleteRange({ from: 3, to: 4 }),
    () => typeText(controller, '乙'),
  ];
  const seen = [look()];
  for (const step of steps) {
    controller.closeUndoGroup();
    step();
    seen.push(look());
  }
  expect(seen).toEqual([`:${J}`, ':center', 'ul[:center]', 'ul[甲:center]', 'ul[:center]', 'ul[乙:center]']);
  for (const before of seen.slice(0, -1).reverse()) {
    selectAllText(r);
    controller.undo();
    expect(look()).toBe(before);
  }
  for (const after of seen.slice(1)) {
    selectAllText(r);
    controller.redo();
    expect(look()).toBe(after);
  }
});

// ---------------------------------------------------------------------------
// 字体、字号
// ---------------------------------------------------------------------------

interface Style {
  fontFamily: string | null;
  fontSize: number | null;
}

/** 每一段里格式相同的每一截文字：[文字, 它的字体和字号]；没有 textStyle 标记的是 null。 */
function styles(node: DocJson): [string, Style | null][][] {
  if (node.type === 'paragraph') {
    return [(node.content ?? []).map((run) => [run.text ?? '', ((run.marks ?? []).find((mark) => mark.type === 'textStyle')?.attrs as Style | undefined) ?? null])];
  }
  return (node.content ?? []).flatMap(styles);
}

/** “接下来在光标处输入的文字”会用的那组标记（工具栏上显示的就是它）。 */
function pending(r: Rig): readonly Mark[] {
  const { storedMarks, selection } = r.controller.editor.state;
  return storedMarks ?? selection.$from.marks();
}

/** 这组标记的名字。 */
const pendingMarks = (r: Rig): string[] => pending(r).map((mark) => mark.type.name).sort();

/** 这组标记里的字体和字号；里面没有 textStyle 标记时是 null。 */
const pendingStyle = (r: Rig): Style | null => (pending(r).find((mark) => mark.type.name === 'textStyle')?.attrs as Style | undefined) ?? null;

const SONG = 'Songti SC';
const KAI = 'Kaiti SC';

it('自带的每一款字体：选哪一款，文档里存的就是它的值', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();

  for (const font of BUNDLED_FONTS) {
    controller.setFontFamily(font.value);
    typeText(controller, '字');
  }
  await main.settle();
  expect(styles(main.vault.getDoc(a))[0]!.map(([, style]) => style?.fontFamily)).toEqual(BUNDLED_FONTS.map((font) => font.value));
  expect(main.reported).toEqual([]);
});

it('没有选区时把字号改回默认：接着打的字不带 textStyle；这一下只换了“接下来用什么格式”，不动文档', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();

  // 字号选 18 → 打几个字 → 回车 → 字号选“默认” → 再打几个字
  controller.setFontSize(18);
  typeText(controller, '大字');
  controller.editor.commands.splitBlock(); // 回车：新的一段接着用上一段的格式
  expect(pendingStyle(rig)).toEqual({ fontFamily: null, fontSize: 18 });
  await main.settle();
  const calls = main.log.length;
  controller.setFontSize(null);
  expect(pendingMarks(rig)).toEqual([]);
  await main.settle();
  expect(main.log.length).toBe(calls); // 没有往主进程发任何东西
  typeText(controller, '默认大小');
  await main.settle();
  expect(main.vault.getDoc(a).content![1]!.content).toEqual([{ type: 'text', text: '默认大小' }]); // 就是一段没有任何标记的文字
  expect(styles(main.vault.getDoc(a))[0]).toEqual([['大字', { fontFamily: null, fontSize: 18 }]]);
  expect(main.reported).toEqual([]);
});

it('没有选区时只把字体、字号中的一项改回默认：另一项留着，加粗也留着；两项都回到默认才不再有 textStyle', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();

  controller.toggle('bold');
  controller.setFontFamily(KAI);
  controller.setFontSize(18);
  typeText(controller, '楷体大字');
  controller.setFontSize(null); // 字号改回默认，字体还在
  expect(pendingStyle(rig)).toEqual({ fontFamily: KAI, fontSize: null });
  typeText(controller, '楷体');
  controller.setFontSize(22);
  controller.setFontFamily(null); // 字体改回默认，字号还在
  expect(pendingStyle(rig)).toEqual({ fontFamily: null, fontSize: 22 });
  typeText(controller, '大字');
  controller.setFontSize(null); // 两项都回到默认了
  expect(pendingMarks(rig)).toEqual(['bold']);
  typeText(controller, '默认');

  await main.settle();
  const doc = main.vault.getDoc(a);
  expect(styles(doc)).toEqual([
    [
      ['楷体大字', { fontFamily: KAI, fontSize: 18 }],
      ['楷体', { fontFamily: KAI, fontSize: null }],
      ['大字', { fontFamily: null, fontSize: 22 }],
      ['默认', null],
    ],
  ]);
  expect(doc.content![0]!.content![3]).toEqual({ type: 'text', marks: [{ type: 'bold' }], text: '默认' });
  expect(main.reported).toEqual([]);
});

it('改回默认（或清除格式）之后再选字体、字号：只改选的那一项，不会把光标旁边文字的另一项带回来', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  controller.setFontFamily(SONG);
  controller.setFontSize(18);
  typeText(controller, '宋体大字');

  // 光标紧跟在 18 磅宋体的字后面：两项都改回默认，再只选一个字体——字号还是默认
  controller.setFontSize(null);
  controller.setFontFamily(null);
  controller.setFontFamily(KAI);
  expect(pendingStyle(rig)).toEqual({ fontFamily: KAI, fontSize: null });
  typeText(controller, '楷体');

  // 光标在 18 磅宋体的字中间，清除格式，再只选一个字号——字体还是默认
  caretIn(rig, '宋体大字', 2);
  controller.clearFormat();
  expect(pendingMarks(rig)).toEqual([]);
  controller.setFontSize(12);
  expect(pendingStyle(rig)).toEqual({ fontFamily: null, fontSize: 12 });
  typeText(controller, '小字');

  await main.settle();
  expect(styles(main.vault.getDoc(a))).toEqual([
    [
      ['宋体', { fontFamily: SONG, fontSize: 18 }],
      ['小字', { fontFamily: null, fontSize: 12 }],
      ['大字', { fontFamily: SONG, fontSize: 18 }],
      ['楷体', { fontFamily: KAI, fontSize: null }],
    ],
  ]);
  expect(main.reported).toEqual([]);
});

it('有选区时改字体、字号：改的是选中的每一截文字，另一项不动；两项都没有值的不留标记；是能撤销的一步', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  const stored = () => styles(main.vault.getDoc(a));
  typeText(controller, '甲乙丙丁');
  controller.editor.commands.selectAll();
  controller.setFontFamily(SONG);
  controller.setFontSize(18);
  const all: Style = { fontFamily: SONG, fontSize: 18 };
  const song: Style = { fontFamily: SONG, fontSize: null };

  select(rig, '乙丙');
  controller.setFontSize(null);
  controller.closeUndoGroup();
  select(rig, '乙');
  controller.setFontFamily(null);
  await main.settle();
  expect(stored()).toEqual([[['甲', all], ['乙', null], ['丙', song], ['丁', all]]]);
  controller.undo();
  await main.settle();
  expect(stored()).toEqual([[['甲', all], ['乙丙', song], ['丁', all]]]);
  controller.redo();

  // 选区里各处不一样：每一截各自改这一项
  controller.editor.commands.selectAll();
  controller.setFontSize(9);
  await main.settle();
  expect(stored()).toEqual([[['甲', { fontFamily: SONG, fontSize: 9 }], ['乙', { fontFamily: null, fontSize: 9 }], ['丙丁', { fontFamily: SONG, fontSize: 9 }]]]);
  controller.setFontSize(null);
  controller.setFontFamily(null);
  await main.settle();
  expect(main.vault.getDoc(a).content![0]!.content).toEqual([{ type: 'text', text: '甲乙丙丁' }]);

  // 硬换行（Shift+回车）也算在选区里：紧跟在它后面打的字用同样的字号
  caretIn(rig, '甲乙', 2);
  controller.editor.commands.setHardBreak();
  controller.editor.commands.selectAll();
  controller.setFontSize(18);
  caretIn(rig, '甲乙', 2);
  controller.editor.commands.setTextSelection(controller.editor.state.selection.from + 1); // 换行的后面
  expect(pendingStyle(rig)).toEqual({ fontFamily: null, fontSize: 18 });
  expect(main.reported).toEqual([]);
});

it('只读的文章：字体、字号改不了，“接下来用什么格式”也不会变', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  controller.setFontFamily(SONG);
  controller.setFontSize(18);
  typeText(controller, '宋体大字');
  await main.settle();
  await actions.trashArticle(a);
  await actions.openFromList(a); // 到回收站里看它
  expect(controller.getSnapshot()).toMatchObject({ articleId: a, editable: false });
  const all: Style = { fontFamily: SONG, fontSize: 18 };

  caretIn(rig, '宋体大字', 4);
  controller.setFontSize(null);
  controller.setFontFamily(null);
  controller.setFontSize(30);
  expect(pendingStyle(rig)).toEqual(all);
  select(rig, '大字');
  controller.setFontSize(null);
  controller.setFontFamily(null);
  controller.setFontSize(30);
  await main.settle();
  expect(styles(controller.editor.getJSON() as DocJson)).toEqual([[['宋体大字', all]]]);
  expect(styles(main.vault.getDoc(a))).toEqual([[['宋体大字', all]]]);
  expect(main.reported).toEqual([]);
});

// ---------------------------------------------------------------------------
// 没有选区时改格式；什么都没改变的命令
// ---------------------------------------------------------------------------

/** 一篇存好了的文章（刚打开，没有撤销历史）：第一段“加粗的字”是粗体，第二段“普通的字”没有格式；都是默认对齐。 */
async function savedSample(): Promise<{ r: Rig; id: string }> {
  let id = '';
  const r = (rig = await bootRenderer((main, category) => {
    id = main.vault.createArticle(
      {
        categoryId: category,
        title: '存好了的',
        doc: {
          type: 'doc',
          content: [
            { type: 'paragraph', attrs: { textAlign: J }, content: [{ type: 'text', marks: [{ type: 'bold' }], text: '加粗的字' }] },
            { type: 'paragraph', attrs: { textAlign: J }, content: [{ type: 'text', text: '普通的字' }] },
          ],
        },
      },
      Date.now(),
    ).id;
  }));
  await r.actions.selectArticle(id);
  expect(r.controller.getSnapshot()).toMatchObject({ articleId: id, editable: true, canUndo: false });
  return { r, id };
}

it('没有选区时取消一个标记、改对齐方式：别的还没打字的格式（刚点的斜体、刚选的字号）不丢', async () => {
  const { r, id } = await savedSample();
  const { main, controller } = r;
  const calls = main.log.length;

  // 光标在加粗的字的中间、末尾、开头都一样
  for (const offset of [2, 4, 0]) {
    caretIn(r, '加粗的字', offset);
    expect(pendingMarks(r)).toEqual(['bold']);
    controller.toggle('italic');
    controller.setFontSize(18);
    controller.toggle('bold'); // 取消加粗
    expect(pendingMarks(r)).toEqual(['italic', 'textStyle']);
    // 编辑器自己的快捷键（⌘B、⌘I）最后调用的是这两个命令：把加粗加回来，把斜体去掉
    controller.editor.commands.toggleBold();
    controller.editor.commands.toggleItalic();
    expect(pendingMarks(r)).toEqual(['bold', 'textStyle']);
  }
  // 这些都只是在换“接下来用什么格式”：文档没有动，不占撤销的一步，也没有往主进程发任何东西
  await main.settle();
  expect(controller.getSnapshot().canUndo).toBe(false);
  expect(main.vault.isDirty).toBe(false);
  expect(main.log.length).toBe(calls);

  // 改对齐方式动的是段落，待用的格式照样带过去。接着打的字：18 磅斜体，不加粗
  caretIn(r, '加粗的字', 2);
  controller.toggle('italic');
  controller.setFontSize(18);
  controller.toggle('bold');
  controller.setAlign('center');
  expect(pendingMarks(r)).toEqual(['italic', 'textStyle']);
  typeText(controller, '新');
  await main.settle();
  expect(paragraphs(main.vault.getDoc(id))[0]).toEqual(['加粗新的字', 'center']);
  expect(main.vault.getDoc(id).content![0]!.content![1]).toEqual({
    type: 'text',
    marks: [{ type: 'textStyle', attrs: { fontFamily: null, fontSize: 18 } }, { type: 'italic' }],
    text: '新',
  });
  expect(main.reported).toEqual([]);
});

it('什么都没改变的格式命令不留痕迹：不占撤销的一步，不算改动，也不往主进程发东西', async () => {
  const { r, id } = await savedSample();
  const { main, controller } = r;
  const calls = main.log.length;
  const before = JSON.stringify(main.vault.getDoc(id));

  for (const place of ['光标', '选区'] as const) {
    if (place === '光标') caretIn(r, '普通的字', 2);
    else select(r, '通的');
    controller.setFontSize(null); // 本来就是默认
    controller.setFontFamily(null);
    controller.setAlign(J); // 本来就是这种对齐方式
    controller.clearFormat(); // 本来就没有格式、就是默认对齐
    controller.indent(1); // 不在列表里：缩进不了
    controller.indent(-1);
  }
  select(r, '粗的');
  controller.editor.commands.unsetItalic(); // 选中的字本来就不是斜体
  await main.settle();
  expect(controller.getSnapshot()).toMatchObject({ canUndo: false, canRedo: false });
  expect(main.vault.isDirty).toBe(false);
  expect(main.log.length).toBe(calls);

  // 真有改变的时候照常算一步
  controller.editor.commands.selectAll();
  controller.setAlign('center');
  await main.settle();
  expect(controller.getSnapshot().canUndo).toBe(true);
  expect(paragraphs(main.vault.getDoc(id)).map(([, align]) => align)).toEqual(['center', 'center']);
  controller.undo();
  await main.settle();
  expect(JSON.stringify(main.vault.getDoc(id))).toBe(before);
  expect(main.reported).toEqual([]);
});
