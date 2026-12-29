/**
 * 链接的规则（见 editor/link.ts）：只有用户自己插入的才是链接；插入、修改、去掉；紧挨着它打的字不在里面；它不是格式；
 * 复制、粘贴、替换；对话框开着的时候正文变了；只读的文章。
 * 真的点它、右键菜单、输入法、真的剪贴板见 tests/e2e/link.e2e.ts；什么样的算网址见 tests/unit/link.test.ts。
 */

import { GapCursor } from '@tiptap/pm/gapcursor';
import { Fragment, Slice } from '@tiptap/pm/model';
import { CellSelection } from '@tiptap/pm/tables';
import { afterEach, describe, expect, it } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { JournalPadError } from '../../src/shared/errors';
import type { DocJson } from '../../src/shared/types';
import { blockAt, bootRenderer, caretIn, copyPaste, fromWeb, levels, paste, pasteRich, pickFigure, press, rangeOf, select, selectFrom, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const A = 'https://a.example';
const B = 'https://b.example/日记';

/** 一段里的字：链接写成 [字](网址)，*加粗*，引用写成 @，硬换行写成 ⏎。 */
function inline(node: DocJson): string {
  let out = '';
  let inside: unknown = null;
  for (const { type, text = '', marks = [] } of [...(node.content ?? []), { type: 'end' } as DocJson]) {
    const href = marks.find((m) => m.type === 'link')?.attrs?.href ?? null;
    if (href !== inside) out += (inside === null ? '' : `](${String(inside)})`) + (href === null ? '' : '[');
    inside = href;
    const word = type === 'citation' ? '@' : type === 'hardBreak' ? '⏎' : text;
    out += marks.some((m) => m.type === 'bold') ? `*${word}*` : word;
  }
  return out;
}

const BLOCKS = new Set(['paragraph', 'caption', 'chatName', 'chatMessage']);
const lines = (node: DocJson): string[] => (BLOCKS.has(node.type) ? [inline(node)] : (node.content ?? []).flatMap(lines));

const text = (value: string, ...marks: NonNullable<DocJson['marks']>): DocJson => ({ type: 'text', text: value, ...(marks.length && { marks }) });
const link = (href: string) => ({ type: 'link', attrs: { href } });
const bold = { type: 'bold' };
const p = (...content: (DocJson | string)[]): DocJson => ({
  type: 'paragraph',
  attrs: { textAlign: 'justify' },
  content: content.filter((c) => c !== '').map((c) => (typeof c === 'string' ? text(c) : c)),
});

/**
 * 新建一篇，正文是这几块。screen：现在正文的每一行；insert：插入一处链接；fill：打开着的对话框填上网址、名字，确定。
 * rightClick：在 needle 的第 offset 个字后面点右键，返回菜单上跟链接有关的几项；beside：指针不在链接上，只是光标紧挨着。
 */
async function open(...blocks: DocJson[]) {
  const r = (rig = await bootRenderer());
  await r.actions.newArticle();
  const { view } = r.controller.editor;
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, Fragment.fromJSON(view.state.schema, blocks)));
  r.controller.closeUndoGroup();
  const screen = (): string[] => lines(r.controller.editor.getJSON() as DocJson);
  const dialog = () => {
    const d = r.getState().dialog;
    return d?.kind === 'link' ? { edit: d.edit, url: d.url, name: d.name } : null;
  };
  const fill = (url: string, name: string | null = dialog()!.name): boolean => r.actions.submitLink(url, name);
  const insert = (url: string, name: string | null = ''): void => {
    void r.actions.runCommand('insertLink');
    expect(dialog()).not.toBeNull();
    expect(fill(url, name)).toBe(true);
    expect(dialog()).toBeNull();
  };
  const rightClick = (needle: string, offset = 1, beside = false) => {
    caretIn(r, needle, offset);
    return r.controller.linkMenu(beside ? null : rangeOf(r, needle).from);
  };
  return { r, screen, dialog, fill, insert, rightClick };
}

/** 菜单上跟链接有关的几项：点在一处链接上；点在别的字上；只读的文章里点在一处链接上。 */
const ON_LINK = { one: true, remove: true, insert: false };
const ON_WORDS = { one: false, remove: false, insert: true };
const READ_ONLY = { one: true, remove: false, insert: false };

describe('插入', () => {
  it('在光标处接着写：显示网址，或者另起的名字；格式和在那里打的字一样；接着打的是普通的字；一处一步撤销；存进文件再读出来还在', async () => {
    const { r, screen, dialog, fill, insert } = await open(p('普通', text('加粗', bold)));
    caretIn(r, '普通', 1);
    await r.actions.runCommand('insertLink');
    expect(dialog()).toEqual({ edit: false, url: '', name: '' });
    expect(fill('这不是网址')).toBe(false);
    expect(dialog()).not.toBeNull(); // 填错了：对话框还在，正文没动
    expect(screen()).toEqual(['普通*加粗*']);
    expect(fill(' a.example ', '')).toBe(true);
    typeText(r.controller, '，');
    caretIn(r, '加粗', 1);
    insert(B, '一篇日记');
    typeText(r.controller, '！');
    // 没写开头的，存的网址补全，显示的还是填的那样
    expect(screen()).toEqual([`普[a.example](${A})，通*加*[*一篇日记*](${B})*！粗*`]);

    // 刚点了加粗、还没打字：链接是加粗的，接着打的也是
    caretIn(r, '普', 0);
    r.controller.toggle('bold');
    insert(A, '头');
    typeText(r.controller, '尾');
    expect(screen()[0]).toMatch(/^\[\*头\*\]\(https:\/\/a\.example\)\*尾\*普/);

    for (const want of [`[*头*](${A})普[a.example](${A})，通*加*[*一篇日记*](${B})*！粗*`, `普[a.example](${A})，通*加*[*一篇日记*](${B})*！粗*`]) {
      r.controller.undo();
      expect(screen()).toEqual([want]);
    }
    const shown = r.controller.editor.getJSON();
    expect(await r.actions.saveFile()).toBe(true);
    const disk = await FileSession.open(r.main.env.file(), 'correct-horse-battery', r.main.env.env);
    expect(disk.vault.getDoc(r.current())).toEqual(shown);
    await disk.close('keep');
  });

  it('打的、粘贴进来的网址只是文字；网页上带着链接的字，粘贴成哪一种都只有字', async () => {
    const { r, screen } = await open(p('看'));
    caretIn(r, '看', 1);
    typeText(r.controller, `${A} `);
    paste(r, Slice.maxOpen(Fragment.fromJSON(r.controller.editor.schema, [p(B)])), { text: B });
    pasteRich(r, Slice.maxOpen(Fragment.fromJSON(r.controller.editor.schema, [p('网页')])), fromWeb('网页'));
    expect(screen()).toEqual([`看${A} ${B}网页`]);
  });

  it('选中了字：给它们加上，加粗的还是加粗；选中的本来就是网址，对话框里已经填好；换了名字的，跟被换掉的字一个格式', async () => {
    const { r, screen, dialog, fill, insert } = await open(p('看这篇', text('报道', bold), '吧'), p(`见 ${A} 。`));
    selectFrom(r, '看这篇', 1, '报道', 2);
    await r.actions.runCommand('insertLink');
    expect(dialog()).toEqual({ edit: false, url: '', name: '这篇报道' });
    fill(A);
    expect(screen()[0]).toBe(`看[这篇*报道*](${A})吧`);
    typeText(r.controller, '，'); // 字不再选着：接着打不会把它们换掉
    expect(screen()[0]).toBe(`看[这篇*报道*](${A})*，*吧`);

    select(r, `${A} `);
    await r.actions.runCommand('insertLink');
    expect(dialog()).toEqual({ edit: false, url: A, name: '' });
    fill(A);
    expect(screen()[1]).toBe(`见 [${A} ](${A})。`);

    select(r, '吧');
    r.controller.toggle('bold');
    insert(B, '去看');
    expect(screen()[0]).toBe(`看[这篇*报道*](${A})*，*[*去看*](${B})`);
    // 选中了字，名字却清空了：显示网址。空文章里全选了，也能写进去
    select(r, '看');
    insert(B, '');
    expect(screen()[0]).toBe(`[${B}](${B})[这篇*报道*](${A})*，*[*去看*](${B})`);
    await r.actions.newArticle();
    r.controller.editor.commands.selectAll();
    await r.actions.runCommand('insertLink');
    expect(dialog()).toEqual({ edit: false, url: '', name: '' });
    fill(A);
    expect(screen()).toEqual([`[${A}](${A})`]);
  });

  it('选中的跨了几段、里面有引用和换行、是表格里的几格：名字不能在对话框里改，都加上链接；图片不能', async () => {
    const cite = { type: 'citation', attrs: { target: 'x', quote: null, before: '', after: '', show: 'date', paren: true } };
    const { r, screen, dialog, insert } = await open(p('甲乙'), p('丙', cite, '丁', { type: 'hardBreak' }, '戊'));
    selectFrom(r, '甲乙', 1, '戊', 1); // 后一段更长
    await r.actions.runCommand('insertLink');
    expect(dialog()).toEqual({ edit: false, url: '', name: null });
    r.store.closeDialog();
    selectFrom(r, '甲乙', 1, '丁', 0);
    insert(A, null);
    expect(screen()).toEqual([`甲[乙](${A})`, `[丙@](${A})丁⏎戊`]);
    selectFrom(r, '丁', 0, '戊', 1);
    await r.actions.runCommand('insertLink');
    expect(dialog()).toEqual({ edit: false, url: '', name: null });
    r.store.closeDialog();

    r.controller.insertTable(2, 2);
    typeText(r.controller, '一');
    press(r, 'Tab');
    typeText(r.controller, '二');
    const { doc, tr } = r.controller.editor.state;
    const cells: number[] = [];
    doc.descendants((node, pos) => void (node.type.spec.tableRole === 'cell' || node.type.spec.tableRole === 'header_cell' ? cells.push(pos) : 0));
    r.controller.editor.view.dispatch(tr.setSelection(CellSelection.create(doc, cells[0]!, cells[1]!)));
    insert(B, null);
    expect(screen()).toEqual(expect.arrayContaining([`[一](${B})`, `[二](${B})`]));

    pickFigure(r, blockIndex(r, 'figure'));
    expect(r.controller.linkMenu(null)).toEqual({ one: false, remove: false, insert: false });
    await r.actions.runCommand('insertLink');
    expect(dialog()).toBeNull();
  });

  it('光标在物体前面的空当里：和在那里打字一样，另起一段写', async () => {
    const { r, screen, insert } = await open(p('甲'));
    r.controller.insertTable(1, 1);
    const { doc, tr } = r.controller.editor.state;
    r.controller.editor.view.dispatch(tr.delete(0, doc.firstChild!.nodeSize));
    r.controller.editor.view.dispatch(r.controller.editor.state.tr.setSelection(new GapCursor(r.controller.editor.state.doc.resolve(0))));
    expect(blockAt(r, 0).node.type.name).toBe('figure');
    insert(A, '乙');
    typeText(r.controller, '丙');
    expect(screen()[0]).toBe(`[乙](${A})丙`);
    expect(blockAt(r, 0).node.attrs.textAlign).toBe('justify');
    expect(blockAt(r, 1).node.type.name).toBe('figure');
  });
});

const blockIndex = (r: Rig, type: string): number => r.controller.editor.state.doc.children.findIndex((node) => node.type.name === type);

describe('修改、去掉', () => {
  it('只改网址，字不动；只改名字，格式不变；显示的就是网址的，跟着新网址变；什么都没改，不留痕迹', async () => {
    const { r, screen, dialog, fill, rightClick } = await open(p('看', text('这篇', link(A)), text('报道', link(A), bold), '。'), p('见', text('a.example', link(A))));
    expect(rightClick('这篇')).toEqual(ON_LINK);
    await r.actions.runCommand('editLink');
    expect(dialog()).toEqual({ edit: true, url: A, name: '这篇报道' });
    fill(B);
    expect(screen()[0]).toBe(`看[这篇*报道*](${B})。`);
    select(r, '报');
    await r.actions.runCommand('insertLink'); // 已经在链接里面：说的就是改它
    expect(dialog()).toEqual({ edit: true, url: B, name: '这篇报道' });
    fill(B, '那篇');
    typeText(r.controller, '，');
    expect(screen()[0]).toBe(`看[那篇](${B})，。`);

    expect(rightClick('a.example', 9)).toEqual(ON_LINK); // 点在它最后一个字的右半边，光标在它后面
    await r.actions.runCommand('editLink');
    expect(dialog()).toEqual({ edit: true, url: 'a.example', name: '' });
    const before = r.controller.editor.state;
    r.controller.closeUndoGroup();
    fill('a.example');
    expect(r.controller.editor.state.doc).toBe(before.doc);
    await r.main.settle();
    r.main.log.length = 0;
    rightClick('a.example');
    await r.actions.runCommand('editLink');
    fill('a.example');
    await r.main.settle();
    expect(r.main.log.filter((line) => line.includes('updateArticle'))).toEqual([]);
    rightClick('a.example');
    await r.actions.runCommand('editLink');
    fill('b.example');
    expect(screen()[1]).toBe('见[b.example](https://b.example)');
    // 只是紧挨在它后面，指针不在它上面：说的不是它，插入的是另一处
    expect(rightClick('b.example', 9, true)).toEqual(ON_WORDS);
    await r.actions.runCommand('editLink');
    expect(dialog()).toBeNull();
    await r.actions.runCommand('insertLink');
    expect(dialog()).toEqual({ edit: false, url: '', name: '' });
    fill(A);
    expect(screen()[1]).toBe(`见[b.example](https://b.example)[${A}](${A})`);
  });

  it('去掉：字都留着，格式不变；选中的碰到几处，一起去掉，只选了半截也整个去掉；一步撤销', async () => {
    const { r, screen, rightClick } = await open(p('甲', text('乙丙', link(A)), '丁', text('戊', link(B), bold), text('己', link(B))));
    const start = screen();
    rightClick('乙丙', 2);
    await r.actions.runCommand('removeLink');
    expect(screen()).toEqual([`甲乙丙丁[*戊*己](${B})`]);
    r.controller.undo();
    expect(screen()).toEqual(start);
    selectFrom(r, '乙丙', 1, '戊', 1);
    expect(r.controller.linkMenu(null)).toEqual({ one: false, remove: true, insert: true });
    await r.actions.runCommand('removeLink');
    expect(screen()).toEqual(['甲乙丙丁*戊*己']);
    r.controller.undo();
    expect(screen()).toEqual(start);
    expect(rightClick('甲', 0, true)).toEqual(ON_WORDS);
    await r.actions.runCommand('removeLink');
    expect(screen()).toEqual(start);
  });

  it('选中了好几处，右键点在其中一处上：打开、修改说的是点着的那处，去掉的是选中的每一处；两处挨在一起，也分得清是哪一处', async () => {
    const { r, screen, dialog, fill, rightClick } = await open(p('甲', text('乙', link(A)), text('丙', link(B)), '丁'));
    r.controller.editor.commands.selectAll();
    expect(r.controller.linkMenu(rangeOf(r, '丙').from)).toEqual({ one: true, remove: true, insert: true });
    await r.actions.runCommand('copyLink');
    expect(r.main.copied).toEqual([B]);
    await r.actions.runCommand('editLink');
    expect(dialog()).toEqual({ edit: true, url: B, name: '丙' });
    fill('c.example', '丙丙');
    expect(screen()).toEqual([`甲[乙](${A})[丙丙](https://c.example)丁`]);
    expect(rightClick('丙丙', 0)).toEqual(ON_LINK); // 光标在两处中间，点着的是后面那处
    await r.actions.runCommand('removeLink');
    expect(screen()).toEqual([`甲[乙](${A})丙丙丁`]);
  });
});

describe('打字、格式', () => {
  it('紧挨着它，前面、后面打的字都不在里面；中间打的在里面，不管刚改过什么格式；从中间分段，新的一段开头也不在里面', async () => {
    const { r, screen } = await open(p(text('甲乙丙', link(A))));
    caretIn(r, '甲乙丙', 3);
    typeText(r.controller, '后');
    caretIn(r, '甲乙丙', 0);
    typeText(r.controller, '前');
    caretIn(r, '甲乙丙', 1);
    typeText(r.controller, '一');
    r.controller.toggle('bold');
    typeText(r.controller, '二');
    r.controller.clearFormat();
    typeText(r.controller, '三');
    expect(screen()).toEqual([`前[甲一*二*三乙丙](${A})后`]);
    press(r, 'Enter');
    typeText(r.controller, '四');
    expect(screen()).toEqual([`前[甲一*二*三](${A})`, `四[乙丙](${A})后`]);
    // 从一处链接中间，选到下一段里按回车
    selectFrom(r, '甲一', 1, '丙', 0);
    press(r, 'Enter');
    typeText(r.controller, '五');
    expect(screen()).toEqual([`前[甲](${A})`, `五[丙](${A})后`]);
  });

  it('在一条消息里也一样：写到一处链接中间按回车，下一条的开头不在链接里', async () => {
    const { r, screen, insert } = await open(p(''));
    r.controller.insertChat(['them']);
    press(r, 'Enter');
    insert(A, '甲乙');
    caretIn(r, '甲乙', 1);
    press(r, 'Enter');
    typeText(r.controller, '再');
    expect(screen()).toEqual(['', `[甲](${A})`, `再[乙](${A})`, '', '']);
  });

  it('它不是格式：清除格式不去掉它；格式刷不带它，也不刷掉它；换字体、字号，它还在', async () => {
    const { r, screen } = await open(p(text('甲乙', link(A), bold), '丙丁'), p(text('戊己', link(B)), '庚'));
    const { controller } = r;
    controller.editor.commands.selectAll();
    controller.clearFormat();
    expect(screen()).toEqual([`[甲乙](${A})丙丁`, `[戊己](${B})庚`]);
    controller.setFontSize(18);
    expect(screen()).toEqual([`[甲乙](${A})丙丁`, `[戊己](${B})庚`]);
    controller.clearFormat();

    select(r, '甲乙');
    controller.toggle('bold');
    controller.copyFormat();
    select(r, '丙丁');
    expect(controller.pasteFormat()).toBe('done');
    selectFrom(r, '戊己', 1, '庚', 1);
    controller.pasteFormat();
    expect(screen()).toEqual([`[*甲乙*](${A})*丙丁*`, `[戊*己*](${B})*庚*`]);
    // 样板没有的格式要去掉，链接留着
    caretIn(r, '戊', 1);
    controller.copyFormat();
    select(r, '甲乙');
    controller.pasteFormat();
    expect(screen()[0]).toBe(`[甲乙](${A})*丙丁*`);
    // 本来就是这个格式：什么都不做，不因为多一处链接就当成不一样
    const { doc } = controller.editor.state;
    controller.pasteFormat();
    expect(controller.editor.state.doc).toBe(doc);
  });
});

describe('复制、粘贴、替换', () => {
  it('这个软件里复制的链接，粘贴成纯文本、带格式都还是链接；只复制一截的，那一截是；贴到列表、另一处链接中间也一样', async () => {
    const { r, screen } = await open(p('看', text('这篇报道', link(A), bold), '。'), p('尾'), levels('•一'));
    select(r, '看这篇报道');
    copyPaste(r, () => caretIn(r, '尾', 1));
    expect(screen()[1]).toBe(`尾看[这篇报道](${A})`);
    r.controller.setPasteStyle('rich');
    expect(screen()[1]).toBe(`尾看[*这篇报道*](${A})`);
    select(r, '篇报');
    copyPaste(r, () => caretIn(r, '一', 1));
    expect(screen()[2]).toBe(`一[篇报](${A})`);

    caretIn(r, '尾', 1);
    void r.actions.runCommand('insertLink');
    r.actions.submitLink(B, '另一处');
    select(r, '篇报');
    copyPaste(r, () => caretIn(r, '另一处', 1));
    expect(screen()[1]).toBe(`尾[另](${B})[篇报](${A})[一处](${B})看[*这篇报道*](${A})`);
    // 在一处链接中间粘贴几个普通的字，和在那里打字一样，是改它显示的字
    select(r, '看');
    copyPaste(r, () => caretIn(r, '一处', 1));
    expect(screen()[1]).toContain(`[一看处](${B})`);
  });

  it('替换：在一处链接里面的，换了还是那处链接，哪怕换的是整个名字；跨出去的不算', async () => {
    const { r, screen } = await open(p('报道：', text('这篇报道', link(A)), '和', text('报道', link(B)), '道'));
    r.controller.find('报道', {});
    expect(r.controller.replaceEvery('文章')).toBe(3);
    expect(screen()).toEqual([`文章：[这篇文章](${A})和[文章](${B})道`]);
    r.controller.find('章道', {});
    r.controller.replaceOne('字');
    expect(screen()).toEqual([`文章：[这篇文章](${A})和[文](${B})字`]);
    r.controller.find('文', {});
    r.controller.replaceEvery('');
    expect(screen()).toEqual([`章：[这篇章](${A})和字`]);
  });
});

describe('对话框开着的时候', () => {
  it('早先放的图片这时才放进来：链接还是写在原来的地方', async () => {
    const { r, screen, fill } = await open(p('甲乙'), p('丙丁'));
    const g = globalThis as unknown as { __jpImageDecode: Promise<void> | null };
    let decoded!: () => void;
    g.__jpImageDecode = new Promise((resolve) => (decoded = resolve));
    try {
      caretIn(r, '甲乙', 1);
      r.actions.insertImageFiles([new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], '图.png', { type: 'image/png' })]);
      caretIn(r, '丙丁', 1);
      await r.actions.runCommand('insertLink');
      decoded();
      await r.main.settle();
      expect(blockAt(r, 1).node.type.name).toBe('figure');
      fill(A, '这里');
      expect(screen()).toEqual(['甲', '', '乙', `丙[这里](${A})丁`]);
    } finally {
      g.__jpImageDecode = null;
    }
  });

  it('屏幕上换了一篇文章：对话框收起，链接不会写进那一篇', async () => {
    const { r, dialog } = await open(p('第一篇'));
    const first = r.current();
    await r.actions.newArticle();
    typeText(r.controller, '第二篇');
    const gate = r.main.gateReply('getArticle');
    const going = r.actions.selectArticle(first);
    await gate.arrived;
    await r.actions.runCommand('insertLink');
    expect(dialog()).not.toBeNull();
    gate.release();
    await going;
    expect(dialog()).toBeNull();
    expect(r.controller.finishLink(A, '写错地方')).toBe(false);
    expect(r.screen()).toBe('第一篇');
  });
});

describe('打开、只读', () => {
  it('打开、复制网址：交给主进程；打不开的说一声；拿着格式刷时那一下是在刷格式；只读的文章里也能，只是改不了', async () => {
    const { r, screen, dialog, rightClick } = await open(p('看', text('这篇', link(A)), '和', text('那篇', link(B))));
    rightClick('这篇', 2);
    await r.actions.runCommand('openLink');
    await r.actions.runCommand('copyLink');
    expect([r.main.opened, r.main.copied]).toEqual([[A], [A]]);

    r.controller.linkClicked(B);
    await r.main.settle();
    expect(r.main.opened).toEqual([A, B]);
    r.controller.startPainter('once');
    r.controller.linkClicked(B);
    r.controller.stopPainter();
    await r.main.settle();
    expect(r.main.opened).toEqual([A, B]);
    r.main.handlers.openLink = () => {
      throw new JournalPadError('INVALID', '只能打开网页和邮件地址');
    };
    await r.actions.openLink('file:///etc/passwd');
    expect(r.getState().toasts.at(-1)).toMatchObject({ level: 'error', message: expect.stringContaining('只能打开网页和邮件地址') });

    const before = screen();
    await r.actions.trashArticle(r.current());
    await r.actions.selectArticle([...r.getState().articles.keys()][0]!);
    expect(rightClick('这篇')).toEqual(READ_ONLY);
    for (const cmd of ['insertLink', 'editLink', 'removeLink'] as const) await r.actions.runCommand(cmd);
    expect(dialog()).toBeNull();
    expect(screen()).toEqual(before);
    await r.actions.runCommand('copyLink');
    expect(r.main.copied).toEqual([A, A]);
  });
});
