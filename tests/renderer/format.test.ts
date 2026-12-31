import { undoDepth } from '@tiptap/pm/history';
import { Fragment, Slice, type Mark, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, expect, it } from 'vitest';
import { BUNDLED_FONTS } from '../../src/renderer/src/editor/fonts';
import { ALIGNS, DEFAULT_ALIGN } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, caretIn, levels, pasteRich, press, rangeOf, select, selectAllText, typeText, type Rig } from './harness';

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

it('带着格式粘贴进来的段落：写明了对齐方式的保持原样；没写的跟粘贴处那一段一样（列表里的也是）；撤销一次就回去', async () => {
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
  const paste = async (slice: Slice) => {
    pasteRich(rig!, slice);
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

it('两个空段落，全选（⌘A）或者从第一个选到第二个：点居中、点列表、再点变回段落、清除格式，都不卡住，各是一步撤销', async () => {
  // 从第一个选到第二个，选区停在第二个空行里：它没有被选中（和有字的行一样，见 blocks.ts），对齐按钮不动它。列表按钮照旧，两段都变。
  for (const [all, a, b] of [[true, 'center', 'right'], [false, 'center', J], [false, 'right', J]] as const) {
    const { r, look } = await blank();
    const { controller } = r;
    press(r, 'Enter');
    // 开关列表之后，全选会变成“从头选到尾”的文字选区：全选的这一轮，每一步之前都重新全选
    const reselect = (): void => void (all ? controller.editor.commands.selectAll() : undefined);
    if (!all) selectAllText(r);
    const second = all ? a : J; // 第二个空行：全选时跟着变，否则不动
    const steps: [() => void, string][] = [
      [() => controller.setAlign(a), `:${a} :${second}`],
      [() => controller.toggle('bulletList'), `ul[:${a} :${second}]`],
      [() => controller.toggle('orderedList'), `ol[:${a} :${second}]`],
      [() => controller.setAlign(all ? b : 'left'), all ? `ol[:${b} :${b}]` : `ol[:left :${J}]`],
      [() => controller.toggle('orderedList'), all ? `:${b} :${b}` : `:left :${J}`],
      [() => controller.clearFormat(), `:${J} :${J}`],
    ];
    const seen: string[] = [];
    for (const [step, after] of steps) {
      reselect();
      controller.closeUndoGroup();
      seen.push(look());
      step();
      expect(look()).toBe(after);
    }
    for (const before of seen.reverse()) {
      controller.undo();
      expect(look()).toBe(before);
    }
  }
});

it('选区的一头伸进了旁边那一段、却一个字都没选中它（⇧↓ 选一行、从上一行末尾选起）：对齐按钮、清除格式改的只有选中了字的那几段，亮着的也是它们的对齐', async () => {
  const { r, look } = await blank();
  const { controller } = r;
  const { editor } = controller;
  // 四段：甲甲（左）、乙乙（右）、一个空行（两端）、丙丙（左）
  typeText(controller, '甲甲');
  controller.setAlign('left');
  editor.commands.splitBlock();
  typeText(controller, '乙乙');
  controller.setAlign('right');
  editor.commands.splitBlock();
  controller.setAlign('justify');
  editor.commands.splitBlock();
  typeText(controller, '丙丙');
  controller.setAlign('left');
  const base = `甲甲:left 乙乙:right :${J} 丙丙:left`;
  expect(look()).toBe(base);
  const emptyLine = rangeOf(r, '丙丙').from - 2; // 空行里的那个位置
  const at = (needle: string, offset: number): number => rangeOf(r, needle).from + offset;
  /** 选中 from 到 to，看亮着哪个对齐按钮，按一下“居中”看成了什么样，再撤销。 */
  const centered = async (from: number, to: number): Promise<[unknown, string]> => {
    editor.commands.setTextSelection({ from, to });
    await Promise.resolve(); // 工具栏的状态在微任务里更新
    const lit = controller.getSnapshot().align;
    controller.closeUndoGroup();
    controller.setAlign('center');
    const after = look();
    if (after !== base) controller.undo();
    expect(look()).toBe(base);
    return [lit, after];
  };

  // ⇧↓ 选一行：选区到了下一段的开头，下一段不算
  expect(await centered(at('甲甲', 0), at('乙乙', 0))).toEqual(['left', `甲甲:center 乙乙:right :${J} 丙丙:left`]);
  // 从上一行的末尾选起（⇧↑ 选一行）：上一段不算
  expect(await centered(at('甲甲', 2), at('乙乙', 2))).toEqual(['right', `甲甲:left 乙乙:center :${J} 丙丙:left`]);
  // 只选了后半截、连同后面的换行：还是只有这一段
  expect(await centered(at('甲甲', 1), at('乙乙', 0))).toEqual(['left', `甲甲:center 乙乙:right :${J} 丙丙:left`]);
  // 两段都选中了字：都算
  expect(await centered(at('甲甲', 1), at('乙乙', 1))).toEqual([null, `甲甲:center 乙乙:center :${J} 丙丙:left`]);
  // 选区停在空行里：空行不算；越过了它才算
  expect(await centered(at('乙乙', 0), emptyLine)).toEqual(['right', `甲甲:left 乙乙:center :${J} 丙丙:left`]);
  expect(await centered(at('乙乙', 0), at('丙丙', 0))).toEqual([null, '甲甲:left 乙乙:center :center 丙丙:left']);
  // 选中的只是两段之间的那一下换行：算换行前面那一段
  expect(await centered(at('甲甲', 2), at('乙乙', 0))).toEqual(['left', `甲甲:center 乙乙:right :${J} 丙丙:left`]);

  // 清除格式也一样：只有选中了字的那一段回到默认对齐
  editor.commands.setTextSelection({ from: at('甲甲', 0), to: at('乙乙', 0) });
  controller.clearFormat();
  expect(look()).toBe(`甲甲:${J} 乙乙:right :${J} 丙丙:left`);
  editor.commands.setTextSelection({ from: at('甲甲', 2), to: at('乙乙', 2) });
  controller.clearFormat();
  expect(look()).toBe(`甲甲:${J} 乙乙:${J} :${J} 丙丙:left`);
  expect(r.main.reported).toEqual([]);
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
// 选中了文字再按回车
// ---------------------------------------------------------------------------

interface Row {
  /** 在正文的第几块里（一块是普通的一段，或者一个列表）。 */
  block: number;
  /** 字前面是什么：• 是圆点，# 是编号，¶ 是列表的一项里没有自己的圆点的一段；普通的一段没有。 */
  dot: string;
  /** 在列表的第几级；不在列表里是 0。 */
  level: number;
  text: string;
  align: string;
  /** 从文档的哪个位置开始。 */
  start: number;
}

/** 正文是一行一行的什么。 */
function rowsOf(doc: PMNode): Row[] {
  const rows: Row[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const $pos = doc.resolve(pos + 1);
    const level = $pos.depth >> 1;
    const dot = !level ? '' : $pos.index(-1) ? '¶' : $pos.node(-2).type.name === 'bulletList' ? '•' : '#';
    rows.push({ block: $pos.index(0), dot, level, text: node.textContent, align: node.attrs.textAlign as string, start: pos + 1 });
    return false;
  });
  return rows;
}

/**
 * 写进正文，一块一个字符串：普通的一段，或者一个多级列表（写法见 levels，编号的列表用“#”）。
 * [ 和 ] 之间是选中的；没有标出来，就是 ⌘A 全选。
 */
function write(r: Rig, blocks: readonly string[]): void {
  const { editor } = r.controller;
  const content = blocks.map((text): DocJson => {
    if (text.startsWith('•')) return levels(text);
    if (text.startsWith('#')) return JSON.parse(JSON.stringify(levels(text.replaceAll('#', '•'))).replaceAll('bulletList', 'orderedList')) as DocJson;
    return { type: 'paragraph', content: [{ type: 'text', text }] };
  });
  editor.commands.setContent({ type: 'doc', content });
  if (blocks.join('').includes('[')) {
    const to = rangeOf(r, ']').from;
    const { from } = rangeOf(r, '[');
    const tr = editor.state.tr.delete(to, to + 1).delete(from, from + 1);
    editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from, to - 1)));
  } else editor.commands.selectAll();
  r.controller.closeUndoGroup();
}

/** 正文现在的样子，写法和 write 一样；| 是光标。 */
function read(r: Rig): string[] {
  const { doc, selection } = r.controller.editor.state;
  const blocks: string[][] = doc.children.map(() => []);
  for (const { block, dot, level, text, start } of rowsOf(doc)) {
    const at = selection.from - start;
    blocks[block]!.push(dot.repeat(level) + (at >= 0 && at <= text.length ? `${text.slice(0, at)}|${text.slice(at)}` : text));
  }
  return blocks.map((lines) => lines.join(' '));
}

it('选中的跨了几段再按回车：选中的去掉，前后剩下的各归各的；整项整项选中的（连同下级）留下空着的一项；全部选中了的，剩一个空行。撤销一步就回去', async () => {
  const { r } = await blank();
  const { controller } = r;
  const { editor } = controller;
  const cases: [before: string[], after: string[]][] = [
    // 前后都有剩下的
    [['•苹果[香蕉 •橘子]西瓜'], ['•苹果 •|西瓜']],
    [['•早饭[很好 ••米饭]很香 ••青菜'], ['•早饭 ••|很香 ••青菜']],
    [['•早饭 ••米饭[很香 •午饭]很好 ••面条'], ['•早饭 ••米饭 •|很好 ••面条']],
    [['•早饭 ••米饭[很香 •午饭 ••面条]很好'], ['•早饭 ••米饭 ••|很好']],
    [['•早饭[很好 ••米饭 •••东北]大米'], ['•早饭 •• •••|大米']], // 上一级去掉了，用空着的一项顶着
    // 后面没有剩下的：在前面剩下的字后面另起一项
    [['•苹果[香蕉 •橘子西瓜] •葡萄'], ['•苹果 •| •葡萄']],
    [['•早饭[很好 ••米饭 ••青菜] •午饭'], ['•早饭 •| •午饭']],
    // 整项整项选中的：留下空着的一项，还是第几级
    [['•一级 ••甲级 ••[二级 •••三级]'], ['•一级 ••甲级 ••|']],
    [['•一级 ••[二级 •••三级 ••••四级]'], ['•一级 ••|']], // 前面没有同级的
    [['•一级 •[二级 ••三级] •四级'], ['•一级 •| •四级']],
    [['•一级 ••[甲级 ••乙级] •二级'], ['•一级 ••| •二级']],
    // 只选到下一项开头的：下一项不动
    [['•一级 •[二级 •]三级'], ['•一级 • •|三级']],
    [['•一级 ••[二级 •••三级 •]四级'], ['•一级 •• •|四级']],
    [['•[一级 ••]二级'], ['• ••|二级']],
    // 列表和普通的一段，两种列表
    [['•苹果[香蕉 •葡萄', '橘子]西瓜'], ['•苹果', '|西瓜']],
    [['苹果[香蕉', '•葡萄 •橘子]西瓜 •桃子'], ['苹果', '•|西瓜 •桃子']],
    [['苹果[香蕉', '•橘子 ••西瓜]', '桃子'], ['苹果', '|', '桃子']],
    [['•苹果[香蕉', '中间', '•橘子]西瓜 •桃子'], ['•苹果 •|西瓜 •桃子']],
    [['•苹果[香蕉', '#葡萄 #橘子]西瓜 #桃子'], ['•苹果', '#|西瓜 #桃子']],
    // 全部选中了：⌘A，或者从头选到尾
    [['•苹果香蕉 ••橘子西瓜', '桃子'], ['|']],
    [['•[苹果香蕉 ••橘子西瓜', '桃子]'], ['|']],
    [['•[苹果 •]'], ['|']],
    [['•[苹果]'], ['|']],
    [['[苹果', '桃子]'], ['|']],
    [['[苹果', '•香蕉 ••橘子 ••]'], ['|']],
  ];
  for (const [before, after] of cases) {
    // 圆点换成编号，编号换成圆点，也一样
    for (const swap of [(text: string) => text, (text: string) => text.replace(/[•#]/g, (dot) => (dot === '•' ? '#' : '•'))]) {
      write(r, before.map(swap));
      const { doc } = editor.state;
      press(r, 'Enter');
      expect(read(r)).toEqual(after.map(swap));
      controller.closeUndoGroup();
      typeText(controller, '新');
      expect(read(r)).toEqual(after.map((text) => swap(text).replace('|', '新|')));
      controller.undo();
      controller.undo();
      expect(editor.state.doc.eq(doc)).toBe(true);
    }
  }
  // 接着打的字，格式跟选区开头那里的一样
  for (const [text, bold] of [['•一级 •[二级 ••三级]', '二级'], ['•苹果[香蕉 •橘子]西瓜', '苹果']] as const) {
    write(r, [text]);
    const { selection } = editor.state;
    select(r, bold);
    controller.toggle('bold');
    editor.commands.setTextSelection(selection);
    press(r, 'Enter');
    expect(pendingMarks(r)).toEqual(['bold']);
  }
});

it('不管从哪儿选到哪儿，按回车：选中的字没了，剩下的每一行都还是原来的级别、圆点、对齐，光标在后面剩下的那一行开头；列表不会断成两个；撤销一步就回去', async () => {
  const { r, look } = await blank();
  const { controller } = r;
  const { editor } = controller;
  for (const list of ['•一级 ••甲级 ••乙级 •••丙级 ••丁级 •二级', '#一级 ##甲级 ##乙级 ###丙级 ##丁级 #二级']) {
    for (const blocks of [[list], ['开头', '再写', list, '末尾']]) {
      write(r, blocks);
      const { tr } = editor.state;
      rowsOf(tr.doc).forEach(({ start }, i) => tr.setNodeAttribute(start - 1, 'textAlign', ALIGNS[i % ALIGNS.length]));
      editor.view.dispatch(tr);
      const { doc } = editor.state;
      const rows = rowsOf(doc);
      /** 从第 i 行的第 a 个字后面，选到第 j 行的第 b 个字后面，按回车之后该是什么样。 */
      const expected = (i: number, a: number, j: number, b: number): Row[] => {
        const [first, last, next] = [rows[i]!, rows[j]!, rows[j + 1]];
        const rest = last.text.slice(b);
        const top = Math.min(...rows.slice(i, j + 1).map((row) => row.level));
        const blankRow = (level: number): Row => ({ ...first, dot: last.dot || first.dot, level, text: '' });
        // 后面没有剩下的：选到了一行的末尾；在列表里，下级也都选完了
        const gone = b > 0 && !rest && (!last.level || !next || next.level <= top);
        const whole = i < j && a === 0 && first.level > 0;
        if (i === 0 && a === 0 && gone && !next) return [{ ...first, dot: '', level: 0, text: '', align: J }]; // 全部选中了
        const below = gone ? (whole ? [] : [{ ...first, text: '' }]) : [{ ...last, text: rest }];
        const missing = gone ? [] : Array.from({ length: Math.max(0, last.level - first.level - 1) }, (_, k) => blankRow(first.level + 1 + k));
        return [...rows.slice(0, i), { ...first, text: first.text.slice(0, a) }, ...missing, ...below, ...rows.slice(j + 1)];
      };
      const show = (all: Row[]): string[] => all.map(({ dot, level, text, align }) => `${dot.repeat(level)}${text} ${align}`);
      const spots = rows.flatMap(({ text }, i) => Array.from({ length: text.length + 1 }, (_, a) => [i, a] as const));
      spots.forEach(([i, a], n) => {
        for (const [j, b] of spots.slice(n + 1)) {
          editor.commands.setTextSelection({ from: rows[i]!.start + a, to: rows[j]!.start + b });
          controller.closeUndoGroup();
          press(r, 'Enter');
          const { doc: now, selection } = editor.state;
          const where = `从第 ${i} 行第 ${a} 个字后面，选到第 ${j} 行第 ${b} 个字后面：${look()}`;
          now.check();
          const after = rowsOf(now);
          expect(show(after), where).toEqual(show(expected(i, a, j, b)));
          expect([selection.empty, selection.from], where).toEqual([true, after.at(j - rows.length)!.start]);
          expect(look(), where).not.toMatch(/\] .l\[/);
          if (!now.eq(doc)) controller.undo();
          expect(editor.state.doc.eq(doc), where).toBe(true);
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------
// 列表里按 Tab
// ---------------------------------------------------------------------------

it('列表里按 Tab 只管缩进：缩进不了的（第一项、选区伸出了列表、选中的几项不同级）什么都不做，选中的字不会被一个制表符顶替；列表外照旧打制表符', async () => {
  const { r } = await blank();
  const { controller, main } = r;
  const { editor } = controller;
  const numbered = (text: string): string => text.replaceAll('•', '#');

  // 选区有一头在列表里，列表又缩进不了：什么都不做
  const still: string[][] = [
    ['前文', '•甲 •乙 •[丙', ']后文'], // ⇧↓ 选中最后一项：选区停在下一段的开头
    ['前文', '•甲 •[乙 •丙', ']后文'], // ⇧↓ 两次
    ['前文', '•甲 •乙[丙丁', '后]文'], // 从列表里选到列表外
    ['[前文', '•]甲 •乙'], // ⇧↓ 选中列表前面那一段：选区停在第一项的开头
    ['前[文', '•甲] •乙'],
    ['•[甲]乙 •丙'], // 第一项：前面没有可以让它当下级的一项
    ['•[]甲乙 •丙'], // 只有光标也一样，不往字里打制表符
    ['•甲 ••[]子一 ••子二'], // 下一级的第一项
    ['•甲 ••子一 ••[子二 •乙]丙'], // 选中的两项不同级
    ['•甲 ••子一 ••[子二 •]乙'],
  ];
  for (const blocks of still) {
    for (const swap of [(text: string) => text, numbered]) {
      write(r, blocks.map(swap));
      const { doc, selection } = editor.state;
      const steps = undoDepth(editor.state);
      const where = blocks.map(swap).join(' / ');
      expect(press(r, 'Tab'), where).toBe(true); // 算处理过了：浏览器不会把焦点移出正文
      expect(editor.state.doc.eq(doc), where).toBe(true);
      expect(editor.state.selection.eq(selection), where).toBe(true);
      expect(undoDepth(editor.state), where).toBe(steps); // 不占撤销的一步
    }
  }

  // 照旧的：列表缩进得了就缩进；选区两头都不在列表里，打一个制表符（选中的字像打字那样被它顶替）
  const moved: [before: string[], after: string[]][] = [
    [['•甲 •[乙] •丙'], ['•甲 ••|乙 •丙']],
    [['•甲 •乙[]丙'], ['•甲 ••乙|丙']],
    [['[]前文', '•甲'], ['\t|前文', '•甲']],
    [['前[文]', '•甲'], ['前\t|', '•甲']],
    [['[前文', '•甲 •乙', '后]文'], ['\t|文']],
  ];
  for (const [before, after] of moved) {
    for (const swap of [(text: string) => text, numbered]) {
      write(r, before.map(swap));
      const { doc } = editor.state;
      expect(press(r, 'Tab')).toBe(true);
      expect(read(r)).toEqual(after.map(swap));
      controller.undo();
      expect(editor.state.doc.eq(doc)).toBe(true);
    }
  }
  await main.settle();
  expect(main.reported).toEqual([]);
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
