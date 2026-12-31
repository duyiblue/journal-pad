/**
 * 粘贴的规则（见 editor/paste.ts）：默认只要文字，和自己在那里打出来的一样；粘贴完可以改成带着原来的格式，再改回来；
 * 什么时候还能改；引用、物体照样带过来；批注跟着走；和切换文章、只读交错在一起。
 * 往物体里面粘贴的种种情形见 figures.test.ts、chat.test.ts；真实的剪贴板、那两个按钮见 tests/e2e/paste.e2e.ts。
 */

import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { CellSelection } from '@tiptap/pm/tables';
import { afterEach, describe, expect, it } from 'vitest';
import type { DocJson } from '../../src/shared/types';
import { blockAt, bootRenderer, caretIn, copyPaste, fromWeb, levels, paste, pickFigure, rangeOf, select, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 一段里的字：*加粗*、/斜体/、字{字号}；引用写成 @，硬换行写成 ⏎。 */
function inline(node: DocJson): string {
  return (node.content ?? [])
    .map(({ type, text, marks = [] }) => {
      const has = (name: string) => marks.find((m) => m.type === name);
      let out = type === 'text' ? text! : type === 'citation' ? '@' : '⏎';
      const size = has('textStyle')?.attrs?.fontSize;
      if (size) out += `{${size}}`;
      if (has('italic')) out = `/${out}/`;
      return has('bold') ? `*${out}*` : out;
    })
    .join('');
}

/** 正文的大样，一段一条：前面几个“•”就是第几级的列表项，“ …”是一项里面的第二段；不是两端对齐的，末尾写着“|对齐方式”。物体写成 [哪一种]。 */
function look(doc: DocJson, level = 0): string[] {
  return (doc.content ?? []).flatMap((node, i) => {
    if (node.type === 'figure') return `[${node.content![0]!.type}]`;
    if (node.type !== 'paragraph') return look(node, node.type === 'listItem' ? level + 1 : level);
    const align = node.attrs!.textAlign === 'justify' ? '' : `|${node.attrs!.textAlign}`;
    return (level && i ? ' …' : '•'.repeat(level)) + inline(node) + align;
  });
}

const B = [{ type: 'bold' }];
const text = (value: string, marks?: DocJson['marks']): DocJson => ({ type: 'text', text: value, ...(marks && { marks }) });
/** 一段字；不给对齐方式的，像网页、纯文字来的那样，没有写明。 */
const p = (content: DocJson[] | string, textAlign?: string): DocJson => ({
  type: 'paragraph',
  ...(textAlign && { attrs: { textAlign } }),
  ...(content.length && { content: typeof content === 'string' ? [text(content)] : content }),
});

/** 新建一篇，正文是这几块。screen：现在的大样；offered：现在是哪一种粘贴，没有可改的是 null。 */
async function open(...blocks: DocJson[]) {
  const r = (rig = await bootRenderer());
  await r.actions.newArticle();
  const { view } = r.controller.editor;
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, Fragment.fromJSON(view.state.schema, blocks)));
  r.controller.closeUndoGroup();
  /** 剪贴板上带格式的那一份，解析出来的样子。 */
  const slice = (...content: DocJson[]): Slice => Slice.maxOpen(Fragment.fromJSON(view.state.schema, content));
  const screen = (): string[] => look(r.controller.editor.getJSON() as DocJson);
  const offered = async () => {
    await Promise.resolve(); // 界面的状态在微任务里更新
    return r.controller.getSnapshot().paste?.style ?? null;
  };
  return { r, slice, screen, offered };
}

describe('默认：只要文字，和自己在那里打出来的一样', () => {
  it('文字用光标处的格式：在加粗的字中间就是加粗；刚点了斜体还没打字，就是斜体，接着打也是；换掉选中的字，跟那些字一样', async () => {
    const { r, slice, screen } = await open(p([text('普通'), text('加粗', B)]), p(''));
    const web = slice(p([text('网'), text('页', [{ type: 'italic' }, { type: 'textStyle', attrs: { fontFamily: null, fontSize: 16 } }])], 'center'));
    caretIn(r, '加粗', 1);
    paste(r, web, fromWeb('网页'));
    expect(screen()).toEqual(['普通*加网页粗*', '']);

    r.controller.editor.commands.setTextSelection(blockAt(r, 1).pos + 1);
    r.controller.toggle('italic');
    paste(r, web, fromWeb('网页'));
    typeText(r.controller, '接着写');
    expect(screen()).toEqual(['普通*加网页粗*', '/网页接着写/']);
    paste(r, slice(p('一'), p(''))); // 最后是空的一行：接着打的也还是斜体
    typeText(r.controller, '二');
    expect(screen().slice(1)).toEqual(['/网页接着写一/', '/二/']);

    select(r, '加网页粗');
    paste(r, web, fromWeb('网页'));
    select(r, '普通');
    paste(r, web, fromWeb('网页'));
    expect(screen()[0]).toBe('网页*网页*');
  });

  it('一行一段，对齐跟着粘贴处那一段；粘到空行上，空行原来怎么对齐还怎么对齐', async () => {
    const { r, slice, screen } = await open(p('甲乙', 'left'), p('', 'right'));
    const web = slice(p('一', 'center'), p('二', 'center'), p('三', 'center'));
    caretIn(r, '甲乙', 1);
    paste(r, web, fromWeb('一\n二\n三'));
    expect(screen()).toEqual(['甲一|left', '二|left', '三乙|left', '|right']);
    r.controller.editor.commands.setTextSelection(blockAt(r, 3).pos + 1);
    paste(r, web, fromWeb('一\n二\n三'));
    expect(screen().slice(3)).toEqual(['一|right', '二|right', '三|right']);
    // 全选了再粘贴：跟着原来的头一段
    r.controller.editor.commands.selectAll();
    paste(r, web, fromWeb('一\n二\n三'));
    expect(screen()).toEqual(['一|left', '二|left', '三|left']);
  });

  it('空行：网页的纯文字里，段与段之间都写着空行，不算；网页上真空着的一行才是一行。只有纯文字的，空行照旧。末尾的换行不另起一段', async () => {
    const { r, slice, screen } = await open(p(''));
    const put = (content: Slice, clip: Parameters<typeof paste>[2]): string[] => {
      paste(r, content, clip);
      const now = screen();
      r.controller.undo();
      expect(screen()).toEqual(['']);
      return now;
    };
    const none = slice(p('')); // 只有纯文字的时候，用不着带格式的那一份
    // 浏览器就是这样写的：两段之间两个换行，中间真有一个空行的是四个，整段选中的末尾也带两个
    expect(put(slice(p('一'), p('二'), p(''), p('三')), fromWeb('一\n\n二\n\n\n\n三\n\n'))).toEqual(['一', '二', '', '三']);
    // <br><br> 也是空行
    expect(put(slice(p([text('一'), { type: 'hardBreak' }, { type: 'hardBreak' }, text('二')])), fromWeb('一\n\n二'))).toEqual(['一', '', '二']);
    // Word：一段一个换行，空行是只有一个不换行空格的段落
    expect(put(slice(p('一'), p('二'), p(String.fromCharCode(0xa0)), p('三')), fromWeb('一\r\n二\r\n\r\n三\r\n'))).toEqual(['一', '二', '', '三']);
    // 两份的字对不上（图片的替代文字、Markdown 的记号）：以纯文字的为准，空行还是不算
    expect(put(slice(p('标题'), p('说明'), p([text('重点', B)])), fromWeb('# 标题\n\n说明\n\n[一张图]\n\n**重点**'))).toEqual(['# 标题', '说明', '[一张图]', '**重点**']);
    expect(put(none, { text: '一\n\n二\n' })).toEqual(['一', '', '二']);
    expect(put(none, { text: `一${String.fromCharCode(0x2028)}二` })).toEqual(['一', '二']); // 苹果的软件里按 ⇧⏎ 换的行
    expect(put(slice(p('一'), p(''), p('二')), fromWeb(`一\n${String.fromCharCode(0xfffc)}\n二`))).toEqual(['一', '', '二']); // 备忘录：中间本来是一张图片
    expect(put(none, { text: '1. 买菜\n2. 做饭' })).toEqual(['1. 买菜', '2. 做饭']); // 还是文字，不变成编号列表
    expect(put(slice(p(' ')), fromWeb(' '))).toEqual([' ']);
  });

  it('在列表里：一行一项，空行不算；粘在一项的中间，后半截跟着最后一项；有下级的，下级也跟着最后一项', async () => {
    const { r, slice, screen } = await open(levels('•甲乙 ••子项 •丙'), p('后面'));
    caretIn(r, '甲乙', 1);
    paste(r, slice(p('')), { text: '一\n\n二\n三' });
    expect(screen()).toEqual(['•甲一', '•二', '•三乙', '••子项', '•丙', '后面']);
    r.controller.undo();
    caretIn(r, '子项', 2);
    paste(r, slice(p('')), { text: '一\n二' });
    expect(screen()).toEqual(['•甲乙', '••子项一', '••二', '•丙', '后面']);
    r.controller.undo();
    // 这个软件里复制的多级列表：粘贴处是第几级，就都是第几级；带格式的，还是原来的几级
    paste(r, slice(levels('•一 ••二 •三')));
    expect(screen()).toEqual(['•甲乙', '••子项一', '••二', '••三', '•丙', '后面']);
    r.controller.setPasteStyle('rich');
    expect(screen()).toEqual(['•甲乙', '••子项一', '•••二', '••三', '•丙', '后面']);
    r.controller.undo();
    r.controller.undo();
    // 粘贴到列表外面：是一段段文字
    caretIn(r, '后面', 2);
    paste(r, slice(levels('•一 ••二 •三')));
    expect(screen()).toEqual(['•甲乙', '••子项', '•丙', '后面一', '二', '三']);
  });
});

describe('改成带格式', () => {
  it('在原处换过去、再换回来，各是一步撤销；别的段落不动，接着打的字在粘贴的内容后面', async () => {
    const { r, slice, screen, offered } = await open(p('开头', 'left'), p('', 'left'), p('后面', 'justify'));
    r.controller.editor.commands.setTextSelection(blockAt(r, 1).pos + 1);
    typeText(r.controller, '打的字'); // 紧接着粘贴：也另算一步
    const web = slice(p([text('标题', B)], 'center'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('一')] }, { type: 'listItem', content: [p('二')] }] });
    paste(r, web, fromWeb('标题\n\n一\n二'));
    const plain = ['开头|left', '打的字标题|left', '一|left', '二|left', '后面'];
    const rich = ['开头|left', '打的字*标题*|left', '•一|left', '•二|left', '后面'];
    expect(screen()).toEqual(plain);
    expect(await offered()).toBe('plain');
    r.controller.setPasteStyle('plain'); // 本来就是
    expect(screen()).toEqual(plain);
    r.controller.setPasteStyle('rich');
    expect(screen()).toEqual(rich);
    expect(await offered()).toBe('rich');
    r.controller.setPasteStyle('plain');
    expect(screen()).toEqual(plain);
    r.controller.setPasteStyle('rich');
    typeText(r.controller, '，接着写');
    expect(screen()).toEqual([...rich.slice(0, 3), '•二，接着写|left', '后面']);

    for (const want of [rich, plain, rich, plain, ['开头|left', '打的字|left', '后面'], ['开头|left', '|left', '后面']]) {
      r.controller.undo();
      expect(screen()).toEqual(want);
    }
  });

  it('两份的字不一样多，前后又都是一样的字：换过去、换回来，不多也不少', async () => {
    const { r, slice, screen } = await open(p('哈哈'));
    caretIn(r, '哈哈', 1);
    paste(r, slice(p('哈哈')), fromWeb('哈'));
    for (const [style, want] of [['rich', '哈哈哈哈'], ['plain', '哈哈哈'], ['rich', '哈哈哈哈']] as const) {
      r.controller.setPasteStyle(style);
      expect(screen()).toEqual([want]);
    }
  });

  it('粘到空行上：带格式的，空行跟着第一段的对齐方式；从居中的一段里只复制几个字也一样', async () => {
    const { r, screen } = await open(p('居中的一段', 'center'), p('', 'left'));
    select(r, '居中');
    copyPaste(r, () => r.controller.editor.commands.setTextSelection(blockAt(r, 1).pos + 1));
    expect(screen()).toEqual(['居中的一段|center', '居中|left']);
    r.controller.setPasteStyle('rich');
    expect(screen()).toEqual(['居中的一段|center', '居中|center']);
  });

  it('正文改了、光标挪了、按了 Esc、撤销了，就不能再改；没有格式可带的，从来就不问', async () => {
    const { r, slice, screen, offered } = await open(p('原来的字'));
    const web = slice(p([text('网页', B)]));
    const again = async (): Promise<void> => {
      caretIn(r, '原来的字', 4);
      paste(r, web, fromWeb('网页'));
      expect(await offered()).toBe('plain');
    };
    const leave: (() => unknown)[] = [
      () => typeText(r.controller, '，'),
      () => caretIn(r, '原来', 1),
      () => r.controller.toggle('bulletList'),
      () => r.controller.undo(),
      () => r.controller.keepPaste(),
    ];
    for (const act of leave) {
      await again();
      act();
      const now = screen();
      expect(await offered()).toBeNull();
      r.controller.setPasteStyle('rich');
      expect(screen()).toEqual(now);
    }
    expect(r.controller.keepPaste()).toBe(false); // 已经没有可收起的：这一下 Esc 留给别的用

    caretIn(r, '原来', 0);
    paste(r, slice(p('只有纯文字')), { text: '只有纯文字' });
    expect(await offered()).toBeNull();
    paste(r, slice(p('网页上没有格式的字')), fromWeb('网页上没有格式的字'));
    expect(await offered()).toBeNull();
    paste(r, slice(p('这里复制的，一样是两端对齐', 'justify')));
    expect(await offered()).toBeNull();
  });

  it('网页的表格：默认是用制表符隔开的几行字，带格式的是一个表格；放不了的东西（网页上的图）：什么都不动，选中的字也留着', async () => {
    const { r, slice, screen, offered } = await open(p('前面'));
    caretIn(r, '前面', 2);
    const row = (...cells: string[]): DocJson => ({ type: 'tableRow', content: cells.map((c) => ({ type: 'tableCell', content: [p(c)] })) });
    const web = slice({ type: 'table', content: [row('日期', '地点'), row('周六', '海边')] });
    paste(r, web, fromWeb('日期\t地点\n周六\t海边\n'));
    expect(screen()).toEqual(['前面日期\t地点', '周六\t海边']);
    r.controller.setPasteStyle('rich');
    expect(screen()).toEqual(['前面', '[table]']);
    r.controller.undo();
    r.controller.undo();
    select(r, '前面');
    paste(r, Slice.empty, fromWeb(''));
    expect(screen()).toEqual(['前面']);
    expect(await offered()).toBeNull();
  });
});

describe('不是格式的东西，纯文本也照样带着', () => {
  it('引用还是引用，字体字号跟着光标处；图片、表格剪切了粘贴到别处，一点不变，也就没有可改的', async () => {
    const { r, slice, screen, offered } = await open(p([text('粗字', B)]), p('后面'));
    const cite: DocJson = { type: 'citation', attrs: { target: 'a', quote: '那句话', before: '', after: '', show: 'date', paren: true } };
    caretIn(r, '粗字', 1);
    paste(r, slice(p([text('想起'), cite, text('那天', [{ type: 'italic' }])])));
    expect(screen()).toEqual(['*粗想起**@**那天字*', '后面']);
    expect(await offered()).toBe('plain');

    caretIn(r, '后面', 2);
    r.controller.insertTable(1, 2);
    r.controller.toggle('bold');
    typeText(r.controller, '格子');
    pickFigure(r, 2);
    const { view } = r.controller.editor;
    const picked = view.state.selection.content();
    const before = blockAt(r, 2).node;
    r.controller.editor.commands.deleteSelection();
    caretIn(r, '后面', 0);
    paste(r, picked);
    expect(screen().slice(1)).toEqual(['[table]', '后面', '']);
    expect(blockAt(r, 1).node.eq(before)).toBe(true);
    expect(await offered()).toBeNull();
    // 字和物体一起复制的：字用粘贴处的格式，物体不变
    caretIn(r, '后面', 2);
    paste(r, new Slice(Fragment.from([view.state.schema.node('paragraph', { textAlign: 'center' }, [view.state.schema.text('居中')]), before]), 1, 0));
    expect(screen()).toEqual([expect.any(String), '[table]', '后面居中', '[table]', '']);
    expect(blockAt(r, 3).node.eq(before)).toBe(true);
  });

  it('几个格子粘贴到表格里，一格对一格，字的格式跟着粘贴处；粘贴文字到选中的几格里，每格都是它', async () => {
    const { r, offered } = await open(p('前面'));
    r.controller.insertTable(2, 2);
    const table = (): PMNode => blockAt(r, 1).node.firstChild!;
    const cells = (): string[] => look({ type: 'doc', content: table().children.flatMap((row) => row.children).map((cell) => cell.firstChild!.toJSON() as DocJson) });
    const pickCells = (from: number, to: number): void => {
      const at: number[] = [];
      table().descendants((node, pos) => void (/cell/.test(node.type.spec.tableRole ?? '') && at.push(blockAt(r, 1).pos + 2 + pos)));
      const { view } = r.controller.editor;
      view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, at[from]!, at[to]!)));
    };
    r.controller.toggle('bold');
    typeText(r.controller, '日期');
    pickCells(0, 1);
    const picked = r.controller.editor.state.selection.content();
    pickCells(2, 3);
    r.controller.setAlign('right');
    pickCells(2, 2);
    paste(r, picked);
    expect(cells()).toEqual(['*日期*', '', '日期|right', '|right']);
    expect(await offered()).toBe('plain');
    r.controller.setPasteStyle('rich');
    expect(cells().slice(2, 3)).toEqual(['*日期*']);
    r.controller.undo();
    pickCells(2, 3);
    paste(r, Slice.empty, { text: '海边' });
    expect(cells()).toEqual(['*日期*', '', '海边|right', '海边|right']);
  });
});

describe('和别的事交错在一起', () => {
  it('剪切了粘贴到别处：批注跟过去；改成带格式、改回来、一路撤销，批注都还在那句话上', async () => {
    const { r } = await open(p([text('今天去了海边，风很大。', B)]), p('第二段'));
    const noted = async (): Promise<string> => {
      await Promise.resolve();
      const { doc } = r.controller.editor.state;
      const [group] = r.controller.getSnapshot().notes.groups;
      const at = r.controller.notes[0]!.passage;
      return group!.kind === 'passage' ? doc.textBetween(0, doc.content.size, '\n').slice(at!.at!, at!.at! + at!.quote.length) : group!.kind;
    };
    select(r, '风很大');
    r.controller.annotate();
    r.controller.writeNote('那时候');
    r.controller.finishNote();
    select(r, '，风很大');
    const cut = r.controller.editor.state.selection.content();
    r.controller.editor.commands.deleteSelection();
    expect(await noted()).toBe('gone');
    caretIn(r, '第二段', 3);
    paste(r, cut);
    expect(await noted()).toBe('风很大');
    r.controller.setPasteStyle('rich');
    expect(await noted()).toBe('风很大');
    r.controller.setPasteStyle('plain');
    expect(await noted()).toBe('风很大');
    for (const want of ['风很大', '风很大', 'gone', '风很大']) {
      r.controller.undo();
      expect(await noted()).toBe(want);
    }
  });

  it('粘贴完点了别的文章，内容还在路上时改成带格式：改的是屏幕上这一篇，也交到主进程；换过去之后就没有可改的了，回来也没有', async () => {
    const { r, slice, offered } = await open(p('甲篇'));
    const { main, controller, actions } = r;
    const a = r.current();
    actions.changeTitle('甲');
    await actions.newArticle();
    const b = r.current();
    typeText(controller, '乙篇');
    await actions.selectArticle(a);
    caretIn(r, '甲篇', 2);
    paste(r, slice(p([text('网页', B)])), fromWeb('网页'));
    const gate = main.gateReply('getArticle');
    const going = actions.selectArticle(b);
    await gate.arrived;
    controller.setPasteStyle('rich');
    gate.release();
    await going;
    expect(r.screen()).toBe('乙篇');
    expect(await offered()).toBeNull();
    controller.setPasteStyle('plain');
    await main.settle();
    expect(look(main.vault.getDoc(a))).toEqual(['甲篇*网页*']);
    expect(look(main.vault.getDoc(b))).toEqual(['乙篇']);
    await actions.selectArticle(a);
    expect(await offered()).toBeNull();
    expect(main.reported).toEqual([]);
  });

  it('只读的文章：粘贴不进去，也改不了；能改了，还可以接着改', async () => {
    const { r, slice, screen, offered } = await open(p('正文'));
    const web = slice(p([text('网页', B)]));
    caretIn(r, '正文', 2);
    paste(r, web, fromWeb('网页'));
    r.controller.setEditable(false);
    r.controller.setPasteStyle('rich');
    expect(screen()).toEqual(['正文网页']);
    paste(r, web, fromWeb('网页'));
    expect(screen()).toEqual(['正文网页']);
    r.controller.setEditable(true);
    expect(await offered()).toBe('plain');
    // 接着再粘贴一次：界面看得出这是另一次，按钮要重新找地方（见 PasteOptions.tsx）
    const last = r.controller.getSnapshot().paste;
    paste(r, web, fromWeb('网页'));
    expect(await offered()).toBe('plain');
    expect(r.controller.getSnapshot().paste).not.toBe(last);
  });
});

it('随便粘贴什么、粘在哪儿：纯文本的一个字不丢，只有粘贴处的格式；改成带格式，和直接带着格式粘贴一样；改回来、撤销，都和当时一样', async () => {
  const { r, slice } = await open(
    p([text('普通'), text('加粗', B)], 'left'),
    levels('•甲项 ••子项 •乙项'),
    p('', 'center'),
    p('末段', 'right'),
  );
  const { controller } = r;
  const { editor } = controller;
  const start = editor.state.doc;
  const between = (a: string, i: number, b: string, j: number): Slice => start.slice(rangeOf(r, a).from + i, rangeOf(r, b).from + j, true);
  const clips = [
    slice(p([text('斜', [{ type: 'italic' }]), text('体')], 'center')),
    slice(p([text('一', B)]), p(''), p('二', 'right')),
    slice(levels('•一 ••二 •••三 •四')),
    between('普通', 1, '子项', 1),
    between('子项', 1, '末段', 1),
    between('甲项', 0, '乙项', 2),
  ];
  const letters = (...parts: string[]): string => [...parts.join('')].sort().join('');
  const places: { from: number; to: number }[] = [];
  start.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    for (let i = 0; i <= node.content.size; i++) places.push({ from: pos + 1 + i, to: pos + 1 + i });
    return false;
  });
  places.push({ ...rangeOf(r, '通加') }, { from: rangeOf(r, '加粗').from + 1, to: rangeOf(r, '子项').from + 1 }, { from: rangeOf(r, '项').from, to: rangeOf(r, '末段').from + 1 });
  /** 直接带着格式粘贴：这个软件原来的做法。 */
  const direct = (clip: Slice): PMNode => {
    const { view } = editor;
    const plugins = view.state.plugins.filter((plugin) => !(plugin as unknown as { key: string }).key.startsWith('jpPaste'));
    let content = clip;
    for (const plugin of plugins) content = plugin.props.transformPasted?.call(plugin, content, view, false) ?? content;
    const event = { clipboardData: { files: [], getData: () => '' } } as unknown as ClipboardEvent;
    if (!plugins.some((plugin) => plugin.props.handlePaste?.call(plugin, view, event, content))) {
      view.dispatch(view.state.tr.replaceSelection(content).setMeta('paste', true).setMeta('uiEvent', 'paste'));
    }
    const { doc } = editor.state;
    controller.undo();
    return doc;
  };
  for (const place of places) {
    for (const clip of clips) {
      const where = `${clip.content} → ${place.from}-${place.to}`;
      editor.commands.setTextSelection(place);
      const rich = direct(clip);
      editor.commands.setTextSelection(place);
      const { selection } = editor.state;
      const marks = selection.empty ? selection.$from.marks() : selection.$from.marksAcross(selection.$to)!;
      paste(r, clip);
      const plain = editor.state.doc;
      plain.check();
      const kept = start.textBetween(0, place.from) + start.textBetween(place.to, start.content.size);
      const added = clip.content.textBetween(0, clip.content.size);
      expect(letters(plain.textContent), where).toBe(letters(kept, added));
      plain.nodesBetween(place.from, editor.state.selection.from, (node) => {
        if (node.isText && added.includes(node.text!)) expect(node.marks, where).toEqual(marks);
      });
      controller.setPasteStyle('rich');
      expect(editor.state.doc.toJSON(), where).toEqual(rich.toJSON());
      const steps = plain.eq(rich) ? 1 : 3;
      controller.setPasteStyle('plain');
      expect(editor.state.doc.eq(plain), where).toBe(true);
      for (let i = 0; i < steps; i++) controller.undo();
      expect(editor.state.doc.eq(start), where).toBe(true);
    }
  }
});
