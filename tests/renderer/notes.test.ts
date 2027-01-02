/**
 * 批注：批在哪儿、写了之后算不算修改文章；正文以后怎么改，它都跟着那段话走、不会丢；
 * 和切换文章、保存、撤销、同步失败交错在一起时，写下的字都在。规则见 src/renderer/src/editor/notes.ts。
 */

import { undoDepth } from '@tiptap/pm/history';
import { Fragment, Slice } from '@tiptap/pm/model';
import { NodeSelection, TextSelection, type Selection } from '@tiptap/pm/state';
import { CellSelection, goToNextCell } from '@tiptap/pm/tables';
import { afterEach, describe, expect, it } from 'vitest';
import type { ArticleInput, Note } from '../../src/shared/types';
import { blockAt, bootRenderer, caretIn, paraDoc, paste, pickFigure, rangeOf, select, sleep, typeText, type Rig } from './harness';

let rig: Rig;
afterEach(async () => {
  await rig?.dispose();
});

const SEA = '风很大，海是灰蓝色的。沿着栈道走了很久，听了一下午的海浪，什么也没想。';
const LIN = '小林说，以后每年都要来一次。我说好。';

/** 启动，打开一篇保存过的文章（正文是这几段）。 */
async function open(...lines: string[]): Promise<Rig> {
  const r = await bootRenderer((main, categoryId) => {
    main.vault.createArticle({ categoryId, title: '周末去了海边', doc: paraDoc(...lines) }, Date.now() - 1000);
  });
  return (rig = r);
}

/** 编辑器的变化要到下一拍才通知到界面（getSnapshot、getNotes）。 */
const tick = (): Promise<void> => sleep(0);

/** 对选中的那段话（没有选中就是整篇）写一条批注。 */
function annotate(r: Rig, text: string): string {
  r.actions.annotate();
  const id = r.controller.getNotes().writing!;
  r.controller.writeNote(text);
  expect(r.controller.finishNote()).toBeNull();
  return id;
}

/** 画在正文里的批注：[批的是哪段话, 那几条批注]；文末的写成 [整篇] / [没了：…]。 */
async function shown(r: Rig): Promise<[string, ...string[]][]> {
  const { notesIn } = await import('../../src/renderer/src/editor/notes');
  const { state } = r.controller.editor;
  return notesIn(state).groups.map(({ kind, range, notes }) => {
    const obj = String.fromCharCode(0xfffc);
    const what = range ? state.doc.textBetween(range.from, range.to, '\n', obj) : kind === 'entry' ? '[整篇]' : `[没了：${notes[0]!.passage!.quote}]`;
    return [what, ...notes.map((n) => n.text)];
  });
}

const inMain = (r: Rig, id = r.current()): Note[] => r.main.vault.getNotes(id);

describe('写一条批注', () => {
  it('选中一段话，批的就是它；写它不算修改文章：正文、修改时间、字数、撤销历史都没有变，但要保存', async () => {
    const r = await open(SEA, LIN);
    const { main, controller, getState } = r;
    const before = main.vault.getMeta(r.current());
    select(r, '听了一下午的海浪');
    r.actions.annotate();
    // 光标收到那段话后面：写完回到正文，不小心按一个键也不会把它换掉
    expect(controller.editor.state.selection).toMatchObject({ empty: true, from: rangeOf(r, '听了一下午的海浪').to });
    controller.writeNote('现在想起来，那天其实是告别。');
    controller.finishNote();
    await main.settle();

    expect(await shown(r)).toEqual([['听了一下午的海浪', '现在想起来，那天其实是告别。']]);
    const [note] = inMain(r);
    expect(note!.passage).toMatchObject({ quote: '听了一下午的海浪', at: SEA.indexOf('听了') });
    expect(note!.createdAt).toBeGreaterThan(before.editedAt);
    expect(main.vault.getMeta(r.current())).toEqual({ ...before, dirty: true, noteCount: 1, noteWords: 14 });
    expect(r.screen()).toBe(`${SEA}\n${LIN}`);
    expect(controller.getSnapshot()).toMatchObject({ words: before.words, canUndo: false });

    expect(await r.actions.saveFile()).toBe(true);
    expect(getState().info?.dirty).toBe(false);
    expect(main.vault.getHistory(r.current()).versions).toEqual([]);
  });

  it('什么都没选、全选了、只选了空白、焦点在标题框里：批的都是整篇', async () => {
    const r = await open('上一段', '   ', '下一段');
    annotate(r, '一');
    r.controller.editor.commands.selectAll();
    annotate(r, '二');
    r.controller.editor.commands.setTextSelection({ from: rangeOf(r, '上一段').to, to: rangeOf(r, '下一段').from });
    annotate(r, '三');
    select(r, '上一段');
    const doc = document as unknown as { activeElement: unknown };
    doc.activeElement = new HTMLInputElement();
    annotate(r, '四');
    doc.activeElement = null;
    expect(await shown(r)).toEqual([['[整篇]', '一', '二', '三', '四']]);
    expect(inMain(r)).toEqual([]); // 还没交过去
    await r.main.settle();
    expect(inMain(r).map((n) => n.passage)).toEqual([null, null, null, null]);
  });

  it('写完批注回到正文接着打字：先前选中的东西不会被换掉，全选了批整篇、整篇只有一句话时也一样', async () => {
    const r = await open(SEA, LIN);
    const { controller } = r;
    controller.editor.commands.selectAll();
    annotate(r, '整篇的想法');
    typeText(controller, '真的。');
    expect(r.screen()).toBe(`${SEA}\n${LIN}真的。`);
    select(r, LIN);
    const doc = document as unknown as { activeElement: unknown };
    doc.activeElement = new HTMLInputElement(); // 焦点在标题框里时写的：正文里的选区在屏幕上看不见，也得收起来
    annotate(r, '还是整篇');
    doc.activeElement = null;
    typeText(controller, '好。');
    expect(r.screen()).toBe(`${SEA}\n${LIN}好。真的。`);
    await r.actions.newArticle();
    typeText(controller, '今天很安静。');
    select(r, '今天很安静。');
    annotate(r, '只有一句');
    typeText(controller, '真的。');
    expect(r.screen()).toBe('今天很安静。真的。');
  });

  it('一个字都没写：不留下，也不算改动。两头的空白去掉；时间从写下第一个字算起', async () => {
    const r = await open(SEA);
    select(r, '海浪');
    r.actions.annotate();
    expect(r.controller.getNotes()).toMatchObject({ count: 0, writing: expect.any(String) as string });
    await r.main.settle();
    expect(r.controller.finishNote()).toBeNull();
    await r.main.settle();
    expect(await shown(r)).toEqual([]);
    expect(r.getState().info?.dirty).toBe(false);

    r.actions.annotate();
    await sleep(30);
    const before = Date.now();
    r.controller.writeNote(' 想');
    r.controller.writeNote(' 想法 \n');
    r.controller.finishNote();
    await r.main.settle();
    expect(inMain(r)).toMatchObject([{ text: '想法' }]);
    expect(inMain(r)[0]!.createdAt).toBeGreaterThanOrEqual(before);
  });

  it('同一段话再批一条：排在后面，旧的不动；又选中同一段话来批，也归到一起。批一段重叠的，另成一组', async () => {
    const r = await open(SEA);
    select(r, '一下午的海浪');
    const first = annotate(r, '第一次');
    await sleep(3);
    r.controller.annotateAgain(first);
    r.controller.writeNote('第二次');
    await sleep(3);
    select(r, '一下午的海浪'); // 上一条还没说写完：选别处写新的，它就算写完了
    annotate(r, '第三次');
    select(r, '海浪');
    annotate(r, '只说海浪');
    expect(await shown(r)).toEqual([
      ['一下午的海浪', '第一次', '第二次', '第三次'],
      ['海浪', '只说海浪'],
    ]);
    // 同一段文字下面有两组：各自写明批的是哪句
    expect(r.controller.getNotes().groups.map((g) => g.quote)).toEqual(['一下午的海浪', '海浪']);
    await r.main.settle();
    expect(new Set(inMain(r).map((n) => n.id)).size).toBe(4);
  });

  it('改一条：写下的时间不变，记下改的时间；改回原样就是没改过。删空了先恢复原样，问过才删', async () => {
    const r = await open(SEA);
    const { main, controller, actions } = r;
    select(r, '海浪');
    const id = annotate(r, '想法');
    await main.settle();
    await actions.saveFile();
    const saved = inMain(r);
    await sleep(5);

    controller.editNote(id);
    controller.writeNote('想法变了');
    await main.settle();
    expect(inMain(r)[0]).toMatchObject({ text: '想法变了', createdAt: saved[0]!.createdAt });
    expect(inMain(r)[0]!.editedAt).toBeGreaterThan(saved[0]!.editedAt);
    controller.writeNote('想法');
    controller.finishNote();
    await main.settle();
    expect(inMain(r)).toEqual(saved);
    expect(r.getState().info?.dirty).toBe(false);

    controller.editNote(id);
    controller.writeNote('');
    expect(controller.finishNote()).toBe(id);
    expect(await shown(r)).toEqual([['海浪', '想法']]);
    await actions.deleteNote(id); // 没有排好回答：取消
    expect(main.confirms.at(-1)).toMatchObject({ message: '删除这条批注？', detail: expect.stringContaining('“想法”') as string });
    expect(await shown(r)).toHaveLength(1);
    main.confirmAnswers.push(0);
    await actions.deleteNote(id);
    await main.settle();
    expect(await shown(r)).toEqual([]);
    expect(inMain(r)).toEqual([]);
  });

  it('旧批注的字删空了、还没写完：这时保存、换文章，存进去的都还是原来那条——删掉一条总要先问过', async () => {
    const r = await open(SEA);
    const { main, controller, actions } = r;
    const a = r.current();
    select(r, '海浪');
    const id = annotate(r, '想法');
    await main.settle();
    await actions.saveFile();
    const saved = inMain(r);
    controller.editNote(id);
    controller.writeNote('');
    await main.settle(); // 主进程手里的（保存、崩溃恢复靠的都是它）一直是原来的
    expect(inMain(r)).toEqual(saved);
    expect(r.getState().info?.dirty).toBe(false);
    controller.writeNote('重写');
    controller.writeNote('');
    await actions.newArticle();
    await main.settle();
    expect(inMain(r, a)).toEqual(saved);
    await actions.selectArticle(a);
    expect(await shown(r)).toEqual([['海浪', '想法']]);
  });

  it('新写的一条还没离开就存过盘：从此是一条旧批注，再删空了也先恢复、问过才删', async () => {
    const r = await open(SEA);
    const { main, controller, actions } = r;
    actions.annotate();
    const id = controller.getNotes().writing!;
    controller.writeNote('写了一大段');
    await actions.saveFile();
    controller.writeNote('写了一大段，又改');
    controller.writeNote('');
    await main.settle();
    expect(inMain(r).map((n) => n.text)).toEqual(['写了一大段']);
    expect(controller.finishNote(id)).toBe(id);
    await main.settle();
    expect(await shown(r)).toEqual([['[整篇]', '写了一大段']]);
    expect(r.getState().info?.dirty).toBe(false);
  });

  it('新写的一条还空着就换了文章：回来时没有留下空的一条', async () => {
    const r = await open(SEA);
    const a = r.current();
    await r.actions.newArticle();
    r.actions.changeTitle('另一篇');
    const b = r.current();
    await r.actions.selectArticle(a);
    r.actions.annotate();
    await r.actions.selectArticle(b);
    await r.actions.selectArticle(a);
    expect(await shown(r)).toEqual([]);
  });

  it('离开一条的那一下，已经在写另一条了：晚到的“写完了”只管原来那条', async () => {
    const r = await open(SEA);
    r.actions.annotate();
    const first = r.controller.getNotes().writing!;
    r.controller.writeNote('第一条');
    r.controller.annotateAgain(first);
    const second = r.controller.getNotes().writing!;
    expect(r.controller.finishNote(first)).toBeNull();
    expect(r.controller.getNotes()).toMatchObject({ writing: second });
    r.controller.writeNote('第二条');
    r.controller.finishNote(second);
    expect(await shown(r)).toEqual([['[整篇]', '第一条', '第二条']]);
  });

  it('问“删除这条批注？”的时候屏幕上换了一篇文章：什么都不删', async () => {
    const r = await open(SEA);
    const { main, actions } = r;
    const a = r.current();
    await actions.newArticle();
    actions.changeTitle('另一篇');
    const b = r.current();
    await actions.selectArticle(a);
    const id = annotate(r, '想法');
    await main.settle();
    let answer!: (choice: number) => void;
    main.handlers.confirm = () => new Promise<number>((resolve) => (answer = resolve));
    const asked = main.waitArrival('confirm');
    const asking = actions.deleteNote(id);
    await asked;
    await actions.selectArticle(b); // 另一篇的内容早就在路上，问的时候才到
    answer(0);
    await asking;
    await main.settle();
    expect(r.current()).toBe(b);
    expect(inMain(r, a).map((n) => n.text)).toEqual(['想法']);
    expect(inMain(r, b)).toEqual([]);
  });

  it('回收站里的文章只能看批注，不能写、改、删', async () => {
    const r = await open(SEA);
    const a = r.current();
    const id = annotate(r, '想法');
    await r.main.settle();
    await r.actions.trashArticle(a);
    await r.actions.selectArticle(a);
    const before = inMain(r, a);
    r.actions.annotate();
    r.controller.annotateAgain(id);
    r.controller.editNote(id);
    r.controller.writeNote('改了');
    r.controller.removeNote(id);
    await r.main.settle();
    expect(r.controller.getNotes()).toMatchObject({ count: 1, writing: null });
    expect(inMain(r, a)).toEqual(before);
  });

  it('正写着，文章开始进回收站：从那一刻起接着敲的字不算', async () => {
    const r = await open(SEA);
    const { main, controller, actions } = r;
    const a = r.current();
    actions.annotate();
    controller.writeNote('写到一半');
    const gate = main.gateReply('trashArticles');
    const going = actions.trashArticle(a);
    await gate.arrived;
    controller.writeNote('写到一半，还在写');
    expect(controller.notes.map((n) => n.text)).toEqual(['写到一半']);
    gate.release();
    await going;
    await main.settle();
    expect(inMain(r, a).map((n) => n.text)).toEqual(['写到一半']);
  });
});

describe('正文以后改了，批注跟着那段话走', () => {
  /** 选中“听了一下午的海浪”批一条，存好盘，返回这时的批注。 */
  async function noted(...lines: string[]): Promise<{ r: Rig; saved: Note[] }> {
    const r = await open(...lines);
    select(r, '听了一下午的海浪');
    annotate(r, '想法');
    await r.main.settle();
    await r.actions.saveFile();
    return { r, saved: inMain(r) };
  }

  it('在它前面、后面、里面打字，把那一段拆成两段，改格式，变成列表：都还是那段话', async () => {
    const { r } = await noted(SEA, LIN);
    const { controller } = r;
    caretIn(r, '风很大', 0);
    typeText(controller, '那天');
    expect(await shown(r)).toEqual([['听了一下午的海浪', '想法']]);
    controller.editor.commands.setTextSelection(rangeOf(r, '海浪').to);
    typeText(controller, '声'); // 紧接在它后面打的字不算进去
    expect(await shown(r)).toEqual([['听了一下午的海浪', '想法']]);
    caretIn(r, '一下午的', 0);
    typeText(controller, '整整');
    expect(await shown(r)).toEqual([['听了整整一下午的海浪', '想法']]);
    caretIn(r, '听了整整', 0);
    controller.editor.commands.splitBlock();
    select(r, '一下午');
    controller.toggle('bold');
    controller.toggle('bulletList');
    await r.main.settle();
    expect(await shown(r)).toEqual([['听了整整一下午的海浪', '想法']]);
    expect(inMain(r)[0]!.passage).toMatchObject({ quote: '听了整整一下午的海浪', at: r.main.text(r.current()).indexOf('听了') });
  });

  it('删掉一截，跟着剩下的走；全删掉了，挪到文末，写明当时批的是整句，而不是最后剩下的那几个字', async () => {
    const { r } = await noted(SEA, LIN);
    const { controller } = r;
    controller.editor.commands.setTextSelection(rangeOf(r, '海浪'));
    controller.editor.commands.deleteSelection();
    expect(await shown(r)).toEqual([['听了一下午的', '想法']]);
    typeText(controller, '海'); // 删掉的几个字又原样打了回来：还是整句
    expect(await shown(r)).toEqual([['听了一下午的', '想法']]);
    typeText(controller, '浪');
    expect(await shown(r)).toEqual([['听了一下午的海浪', '想法']]);
    for (const rest of ['听了一下午的', '听了', '听']) {
      controller.editor.commands.setTextSelection({ from: rangeOf(r, '听').from + rest.length, to: rangeOf(r, '，什么也没想').from });
      controller.editor.commands.deleteSelection();
      expect(await shown(r)).toEqual([[rest, '想法']]);
    }
    controller.editor.commands.setTextSelection({ from: rangeOf(r, '听').from, to: rangeOf(r, '，什么也没想').from });
    controller.editor.commands.deleteSelection();
    expect(await shown(r)).toEqual([['[没了：听了一下午的海浪]', '想法']]);
    await r.main.settle();
    expect(inMain(r)[0]!.passage).toMatchObject({ quote: '听了一下午的海浪', at: null });
    expect(r.controller.getNotes().groups).toMatchObject([{ kind: 'gone', quote: '听了一下午的海浪' }]);
  });

  it('撤销：一步步回到原来，批注也一步步回去；都撤销完，和存着的一模一样，“未保存”自己消失', async () => {
    const { r, saved } = await noted(SEA, LIN);
    const { controller } = r;
    const cut = (from: number, to: number): void => {
      controller.editor.commands.setTextSelection({ from, to });
      controller.editor.commands.deleteSelection();
      controller.closeUndoGroup();
    };
    cut(rangeOf(r, '海浪').from, rangeOf(r, '海浪').to);
    cut(rangeOf(r, '一下午').from, rangeOf(r, '一下午').to);
    cut(rangeOf(r, '沿着').from, rangeOf(r, '，什么').to);
    const steps = ['[没了：听了一下午的海浪]', '听了的', '听了一下午的', '听了一下午的海浪'];
    expect((await shown(r))[0]![0]).toBe(steps[0]);
    await r.main.settle();
    for (const step of steps.slice(1)) {
      controller.undo();
      expect((await shown(r))[0]![0]).toBe(step);
    }
    await r.main.settle();
    expect(inMain(r)).toEqual(saved);
    expect(r.getState().info?.dirty).toBe(false);
    for (const step of steps.slice(0, 3).reverse()) {
      controller.redo();
      expect((await shown(r))[0]![0]).toBe(step);
    }
  });

  it('删掉那段话之后改了批注，再撤销删除：批注回到原处，写的是改过的字', async () => {
    const { r } = await noted(SEA, LIN);
    const { controller } = r;
    select(r, '听了一下午的海浪');
    controller.editor.commands.deleteSelection();
    controller.editNote(controller.getNotes().groups[0]!.notes[0]!.id);
    controller.writeNote('改过的想法');
    controller.finishNote();
    controller.undo();
    expect(await shown(r)).toEqual([['听了一下午的海浪', '改过的想法']]);
    controller.redo();
    expect(await shown(r)).toEqual([['[没了：听了一下午的海浪]', '改过的想法']]);
  });

  it('整句换成了别的话：不跟着新的走，挪到文末；删掉再原样打回来，还是它', async () => {
    const { r, saved } = await noted(SEA, LIN);
    const { controller } = r;
    select(r, '听了一下午的海浪');
    typeText(controller, '后来下雨了');
    expect(await shown(r)).toEqual([['[没了：听了一下午的海浪]', '想法']]);
    select(r, '后来下雨了');
    typeText(controller, '听了一下午的海浪');
    expect(await shown(r)).toEqual([['听了一下午的海浪', '想法']]);
    await r.main.settle();
    expect(inMain(r)).toEqual(saved);
    expect(r.getState().info?.dirty).toBe(false);
  });

  it('剪切、粘贴到别处：跟过去；同样的字别处本来就有，不会认错', async () => {
    const r = await open('我们去了海边，风很大。', '后来又去了海边，人很多。', '晚上回家了。');
    const { controller } = r;
    select(r, '海边');
    annotate(r, '第一次的海边');
    const first = blockAt(r, 0);
    const piece = controller.editor.state.doc.slice(first.pos, first.pos + first.node.nodeSize);
    const view = controller.editor.view;
    view.dispatch(view.state.tr.delete(first.pos, first.pos + first.node.nodeSize));
    expect(await shown(r)).toEqual([['[没了：海边]', '第一次的海边']]); // 第二段里也有“海边”，但不是它
    controller.editor.commands.setTextSelection(view.state.doc.content.size - 1);
    controller.editor.commands.splitBlock();
    paste(r, new Slice(piece.content, 1, 1));
    expect(r.screen()).toBe('后来又去了海边，人很多。\n晚上回家了。\n我们去了海边，风很大。');
    expect(await shown(r)).toEqual([['海边', '第一次的海边']]);
    await r.main.settle();
    expect(inMain(r)[0]!.passage!.at).toBe(r.screen().lastIndexOf('海边'));
  });

  it('剪切、拖动的那一截哪怕只有两个字，批注也跟过去；隔了一阵再粘贴、撤销重做也行', async () => {
    const r = await open('和小林吃饭。', '下午去看海。', '晚上回家了。');
    const { controller } = r;
    const { view } = controller.editor;
    const cut = (text: string): Slice => {
      select(r, text);
      const { from, to } = view.state.selection;
      const slice = view.state.doc.slice(from, to);
      view.dispatch(view.state.tr.deleteSelection().setMeta('uiEvent', 'cut'));
      controller.closeUndoGroup();
      return slice;
    };
    select(r, '小林');
    annotate(r, '谁');
    const name = cut('小林');
    expect(await shown(r)).toEqual([['[没了：小林]', '谁']]);
    caretIn(r, '下午去看海。', 2);
    typeText(controller, '我们和');
    typeText(controller, '小林'); // 自己打的这两个字不是它：剪切的那两个字还没有粘贴
    expect(await shown(r)).toEqual([['[没了：小林]', '谁']]);
    controller.closeUndoGroup();
    paste(r, name);
    controller.closeUndoGroup();
    expect(r.screen()).toBe('和吃饭。\n下午我们和小林小林去看海。\n晚上回家了。');
    expect((await shown(r))[0]![0]).toBe('小林');
    const { notesIn } = await import('../../src/renderer/src/editor/notes');
    const at = (): number | null | undefined => notesIn(view.state).placed[0]!.note.passage?.at;
    expect(at()).toBe(r.screen().lastIndexOf('小林'));
    controller.undo();
    expect(at()).toBeNull();
    controller.redo();
    expect(at()).toBe(r.screen().lastIndexOf('小林'));

    // 拖动一行：一步里先删后放
    const line = blockAt(r, 1);
    const tr = view.state.tr.delete(line.pos, line.pos + line.node.nodeSize);
    view.dispatch(tr.insert(tr.doc.content.size, line.node).setMeta('uiEvent', 'drop'));
    expect(r.screen()).toBe('和吃饭。\n晚上回家了。\n下午我们和小林小林去看海。');
    expect(at()).toBe(r.screen().lastIndexOf('小林'));
  });

  it('两处一样的话，批的那一处剪下来贴到另一处后面：正文和原来一字不差，批注换了地方。撤销、重做到哪一步，它就在那一步时的地方', async () => {
    const r = await open('甲乙甲乙');
    const { controller } = r;
    const { view } = controller.editor;
    controller.editor.commands.setTextSelection({ from: 1, to: 3 });
    annotate(r, '前一个');
    await r.main.settle();
    await r.actions.saveFile();
    const saved = inMain(r);
    const { notesIn } = await import('../../src/renderer/src/editor/notes');
    const at = (): number | null | undefined => notesIn(view.state).placed[0]!.note.passage?.at;
    const edit = (from: number, to: number, text = ''): void => {
      view.dispatch(text ? view.state.tr.insertText(text, from, to) : view.state.tr.delete(from, to));
      controller.closeUndoGroup();
    };
    const undo = (times: number): void => Array.from({ length: times }).forEach(() => controller.undo());
    // 先走一条后来撤销掉的岔路：也是改了两步、正文和原来一字不差，批注还在前一个上；第三步才动到它
    edit(5, 5, '丙');
    edit(5, 6);
    edit(1, 3);
    undo(3);
    expect(at()).toBe(0);
    // 剪下前一个，贴到末尾
    const piece = view.state.doc.slice(1, 3);
    view.dispatch(view.state.tr.delete(1, 3).setMeta('uiEvent', 'cut'));
    controller.closeUndoGroup();
    controller.editor.commands.setTextSelection(3);
    paste(r, piece);
    controller.closeUndoGroup();
    expect(r.screen()).toBe('甲乙甲乙');
    expect(at()).toBe(2);
    // 在别处打了字又撤销：岔路上记着的“改了两步、批注在前一个上”已经回不去了，不能照它放
    edit(5, 5, '丁');
    undo(1);
    expect(at()).toBe(2);
    const steps = [0, null, 2];
    for (const step of [1, 0]) {
      controller.undo();
      expect(at(), `撤销到第 ${step} 步`).toBe(steps[step]);
    }
    for (const step of [1, 2]) {
      controller.redo();
      expect(at(), `重做到第 ${step} 步`).toBe(steps[step]);
    }
    undo(2);
    await r.main.settle();
    expect(inMain(r)).toEqual(saved);
    expect(r.getState().info?.dirty).toBe(false);
  });

  it('撤销回到一个批的话已经不在了的样子：放回来的字里正好有一样的话、后文也一样，批注也不挂上去', async () => {
    const r = await open('早上去了海边。后来又去了海边，听了一下午的海浪，什么也没想。');
    const { controller } = r;
    const { view } = controller.editor;
    const second = r.screen().lastIndexOf('海边') + 1;
    controller.editor.commands.setTextSelection({ from: second, to: second + 2 });
    annotate(r, '第二次');
    select(r, '早上');
    annotate(r, '哪天');
    const cut = (from: string, to: string): void => {
      view.dispatch(view.state.tr.delete(rangeOf(r, from).from, rangeOf(r, to).to));
      controller.closeUndoGroup();
    };
    cut('。后来', '又去了海边'); // 批的那个“海边”没了；前一个“海边”后面接上了它原来的后文
    expect(r.screen()).toBe('早上去了海边，听了一下午的海浪，什么也没想。');
    expect(await shown(r)).toEqual([['早上', '哪天'], ['[没了：海边]', '第二次']]);
    cut('早上', '听了');
    controller.undo();
    expect(await shown(r)).toEqual([['早上', '哪天'], ['[没了：海边]', '第二次']]);
    controller.undo();
    await r.main.settle();
    expect(inMain(r).map((n) => [n.text, n.passage?.at])).toEqual([['第二次', second - 1], ['哪天', 0]]);
  });

  it('批的那句话拖到了别的段落里，撤销：批注跟着它回到原处', async () => {
    const r = await open('下午去看海。', '晚上回家了。');
    const { controller } = r;
    const { view } = controller.editor;
    select(r, '看海');
    const { from, to } = view.state.selection;
    annotate(r, '那一次');
    controller.closeUndoGroup();
    const tr = view.state.tr.delete(from, to);
    view.dispatch(tr.insert(tr.mapping.map(blockAt(r, 1).pos + 3), view.state.doc.slice(from, to).content).setMeta('uiEvent', 'drop'));
    expect(r.screen()).toBe('下午去。\n晚上看海回家了。');
    expect(await shown(r)).toEqual([['看海', '那一次']]);
    controller.undo();
    expect(r.screen()).toBe('下午去看海。\n晚上回家了。');
    expect(await shown(r)).toEqual([['看海', '那一次']]);
  });

  it('别处本来就有一模一样的话：批的那一处删掉了，批注留在文末，不挂到另一处；以后照样再写一遍的，也不是它', async () => {
    const long = '我爱你就像风走了八千里不问归期。';
    const r = await open('周一', '今天心情：很好', '今天天气：晴', long, '周二', '今天心情：很好', '今天天气：晴', long);
    const { controller } = r;
    const { view } = controller.editor;
    const removeBlock = (i: number): void => {
      const { pos, node } = blockAt(r, i);
      view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
    };
    select(r, '很好');
    annotate(r, '周一为什么很好');
    select(r, long);
    annotate(r, '周一抄的');
    removeBlock(1);
    removeBlock(2);
    const gone = [
      ['[没了：很好]', '周一为什么很好'],
      [`[没了：${long}]`, '周一抄的'],
    ];
    expect(await shown(r)).toEqual(gone);
    // 周三：一个字一个字写出同样的格式
    controller.editor.commands.setTextSelection(view.state.doc.content.size - 1);
    for (const text of ['周三', '今天心情：很好', '今天天气：晴']) {
      controller.editor.commands.splitBlock();
      for (const char of text) typeText(controller, char);
    }
    expect(await shown(r)).toEqual(gone);
  });

  it('恢复历史版本：批注不属于哪一个版本。那段话在就贴着它，不在就挪到文末；再撤销，一切照旧', async () => {
    const { r } = await noted(SEA, LIN);
    const { main, controller, actions } = r;
    controller.editor.commands.setTextSelection({ from: blockAt(r, 1).pos + 1, to: controller.editor.state.doc.content.size - 1 });
    controller.editor.commands.deleteSelection();
    typeText(controller, '这一段后来重写过。');
    select(r, '后来重写');
    annotate(r, '批新写的这句');
    await main.settle();
    await actions.saveFile();
    const saved = inMain(r);
    const [version] = main.vault.getHistory(r.current()).versions;
    expect(actions.restoreVersion(r.current(), main.vault.getVersionDoc(r.current(), version!.t))).toBe(true);
    expect(r.screen()).toBe(`${SEA}\n${LIN}`);
    expect(await shown(r)).toEqual([
      ['听了一下午的海浪', '想法'],
      ['[没了：后来重写]', '批新写的这句'],
    ]);
    controller.undo();
    await main.settle();
    expect(inMain(r)).toEqual(saved);
    expect(r.getState().info?.dirty).toBe(false);
  });

  it('批图片：连着题注一起拖到别处、剪切再粘贴，批注都跟着这张图片', async () => {
    const r = await open('上面', '下面');
    const { main, controller } = r;
    const png = (n: number): File => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n])], `${n}.png`, { type: 'image/png' });
    caretIn(r, '上面', 2);
    r.actions.insertImageFiles([png(1), png(2)]);
    await main.settle();
    pickFigure(r, 2); // 第二张
    annotate(r, '这张照片里的人');
    const obj = String.fromCharCode(0xfffc);
    expect(await shown(r)).toEqual([[obj, '这张照片里的人']]);
    const src = blockAt(r, 2).node.firstChild!.attrs.src as string;
    const { notesIn } = await import('../../src/renderer/src/editor/notes');
    const on = (): unknown => {
      const { state } = controller.editor;
      const { range } = notesIn(state).placed[0]!;
      return range && state.doc.nodeAt(range.from)?.attrs.src;
    };
    expect(on()).toBe(src);
    // 拖到最上面：一步里先删后放
    const view = controller.editor.view;
    const fig = blockAt(r, 2);
    view.dispatch(view.state.tr.delete(fig.pos, fig.pos + fig.node.nodeSize).insert(0, fig.node));
    expect(blockAt(r, 0).node.firstChild!.attrs.src).toBe(src);
    expect(on()).toBe(src);
    // 剪切，再粘贴
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)).deleteSelection());
    expect(on()).toBeNull();
    await tick();
    expect(controller.getNotes().groups).toMatchObject([{ kind: 'gone' }]);
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, fig.node));
    expect(on()).toBe(src);
  });

  it('图片认的是哪一张：批过的那张删掉了，旁边的、后来放在原处的都不是它；放回同一张，批注又跟过去', async () => {
    const r = await open(SEA, LIN);
    const { main, controller } = r;
    const png = (n: number): File => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n])], `${n}.png`, { type: 'image/png' });
    const insert = async (...pictures: number[]): Promise<void> => {
      caretIn(r, SEA, SEA.length);
      r.actions.insertImageFiles(pictures.map(png));
      await main.settle();
    };
    const removeImage = (): void => {
      pickFigure(r, 1);
      controller.editor.commands.deleteSelection();
    };
    const obj = String.fromCharCode(0xfffc);
    await insert(1, 2, 3);
    const src = blockAt(r, 1).node.firstChild!.attrs.src as string;
    pickFigure(r, 1);
    annotate(r, '第一张照片');
    removeImage();
    expect(await shown(r)).toEqual([[`[没了：${obj}]`, '第一张照片']]); // 后面还有两张，都不是它
    const second = blockAt(r, 1).node;
    controller.editor.commands.setTextSelection(controller.editor.state.doc.content.size - 1);
    paste(r, new Slice(Fragment.from(second), 0, 0)); // 粘贴的是另一张
    expect(await shown(r)).toEqual([[`[没了：${obj}]`, '第一张照片']]);
    controller.undo();
    removeImage();
    removeImage();
    await insert(4);
    expect(await shown(r)).toEqual([[`[没了：${obj}]`, '第一张照片']]);
    removeImage();
    await insert(1);
    expect(blockAt(r, 1).node.firstChild!.attrs.src).toBe(src);
    expect(await shown(r)).toEqual([[obj, '第一张照片']]);

    // 批的是一句话连着下面的图片：图片换了一张，批注只跟着那句话
    const fig = blockAt(r, 1);
    controller.editor.commands.setTextSelection({ from: rangeOf(r, '什么也没想').from, to: fig.pos + fig.node.nodeSize - 1 });
    annotate(r, '这句和照片');
    expect((await shown(r))[0]).toEqual([`什么也没想。\n${obj}`, '这句和照片']);
    removeImage();
    await insert(5);
    expect((await shown(r))[0]).toEqual(['什么也没想。', '这句和照片']);
    // 存好重新打开以后，已经不知道当初批的是哪一张：不猜
    await main.settle();
    const { placeNotes } = await import('../../src/renderer/src/editor/notes');
    const placed = placeNotes(controller.editor.state.doc, inMain(r).map((n) => ({ ...n, passage: n.passage && { ...n.passage, at: 3 } })));
    expect(placed.map((p) => p.range !== null)).toEqual([false, true]);
  });

  it('表格的格子、聊天记录、题注、列表里的字都能批；画在整个物体下面，列表里的画在那一项里面', async () => {
    const r = await open('正文');
    const { controller } = r;
    controller.editor.commands.setTextSelection(3);
    controller.insertTable(2, 2);
    typeText(controller, '格子里的字');
    controller.editor.commands.setTextSelection(controller.editor.state.doc.content.size - 1);
    controller.insertChat(['them', 'me']);
    typeText(controller, '小林');
    controller.editor.commands.setTextSelection(controller.editor.state.doc.content.size - 1);
    typeText(controller, '一项');
    controller.toggle('bulletList');
    for (const word of ['格子里的字', '小林', '一项']) {
      select(r, word);
      annotate(r, word);
    }
    const { notesIn } = await import('../../src/renderer/src/editor/notes');
    const { doc } = controller.editor.state;
    const places = notesIn(controller.editor.state).groups.map(({ at }) => {
      const $at = doc.resolve(at);
      return `${$at.parent.type.name}/${$at.nodeBefore?.type.name}`;
    });
    expect(places).toEqual(['doc/figure', 'doc/figure', 'listItem/paragraph']);
  });

  it('合并、拆分格子，取消列表：字还是那些字，批注就还在上面', async () => {
    const r = await open('正文');
    const { controller } = r;
    const { view } = controller.editor;
    controller.editor.commands.setTextSelection(3);
    controller.insertTable(2, 2);
    for (const text of ['甲', '海边', '乙', '去了']) {
      typeText(controller, text);
      goToNextCell(1)(view.state, view.dispatch);
    }
    select(r, '海边');
    annotate(r, '哪个海边');
    const cellOf = (text: string): number => {
      const $pos = view.state.doc.resolve(rangeOf(r, text).from);
      return $pos.before($pos.depth - 1);
    };
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, cellOf('甲'), cellOf('海边'))));
    expect(controller.tableCommand('merge')).toBe(true);
    expect(view.state.doc.resolve(rangeOf(r, '海边').from).node(-1).childCount).toBe(2);
    expect(await shown(r)).toEqual([['海边', '哪个海边']]);
    expect(controller.tableCommand('split')).toBe(true);
    expect(await shown(r)).toEqual([['海边', '哪个海边']]);
    controller.editor.commands.setTextSelection(view.state.doc.content.size - 1);
    typeText(controller, '一项');
    controller.toggle('bulletList');
    select(r, '一项');
    annotate(r, '做完了');
    controller.editor.commands.selectAll();
    controller.toggle('bulletList');
    controller.editor.commands.setTextSelection(view.state.doc.content.size - 1);
    controller.toggle('bulletList');
    expect((await shown(r))[1]).toEqual(['一项', '做完了']);
  });

  // 换一串随机数再跑：NOTES_SEED=7 npx vitest run --config vitest.renderer.config.mts notes -t 随便怎么改
  it('随便怎么改，改完全部撤销：批注和原来一模一样；改的过程中一条都不会少', async () => {
    let x = Number(process.env.NOTES_SEED ?? 1) * 7919;
    const rnd = (n: number): number => Math.floor((((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32) * n));
    const r = await open('哈哈哈哈哈哈，我们去了海边。海边的风很大，海边的人很多。', '嗯。', '嗯。', '嗯。我们去了海边，听了一下午的海浪。', '最后一段，也说海边。');
    const { controller, main } = r;
    const size = (): number => controller.editor.state.doc.content.size;
    const span = (): Selection => {
      const { doc } = controller.editor.state;
      const [a, b] = [rnd(size() + 1), rnd(size() + 1)].sort((p, q) => p - q);
      return TextSelection.between(doc.resolve(a!), doc.resolve(b!));
    };
    for (let i = 0; i < 12; i++) {
      const { view } = controller.editor;
      view.dispatch(view.state.tr.setSelection(span()));
      annotate(r, `批注${i}`);
    }
    await main.settle();
    await r.actions.saveFile();
    const saved = inMain(r);
    for (let round = 0; round < 40; round++) {
      const { view } = controller.editor;
      const edits = 1 + rnd(8);
      for (let i = 0; i < edits; i++) {
        const k = rnd(10);
        view.dispatch(view.state.tr.setSelection(span()));
        if (k < 3) controller.editor.commands.deleteSelection();
        else if (k < 5) typeText(controller, ['海边', '嗯。', '哈', 'x'][rnd(4)]!);
        else if (k < 6) controller.editor.commands.splitBlock();
        else if (k < 7) controller.toggle(rnd(2) ? 'bulletList' : 'bold');
        else if (k < 8) {
          const slice = view.state.selection.content();
          controller.editor.commands.deleteSelection();
          view.dispatch(view.state.tr.setSelection(span()));
          paste(r, slice);
          if (rnd(2)) controller.setPasteStyle('rich');
        } else if (k < 9) controller.undo();
        else if (rnd(2)) controller.insertRule();
        else controller.setAlign('center');
        controller.closeUndoGroup();
        const notes = (await shown(r)).flatMap(([, ...texts]) => texts).sort();
        expect(notes, `第 ${round} 轮第 ${i} 步`).toEqual(saved.map((n) => n.text).sort());
      }
      while (undoDepth(controller.editor.state) > 0) controller.undo();
      await controller.flush();
      expect(r.screen(), `第 ${round} 轮`).toContain('哈哈哈哈哈哈，我们去了海边。');
      expect(inMain(r), `第 ${round} 轮`).toEqual(saved);
      expect(main.vault.isDirty, `第 ${round} 轮`).toBe(false);
    }
  });
});

describe('和别的操作交错在一起', () => {
  it('写到一半点了别的文章：写下的字留在原来那篇；内容还在路上时接着写的也是', async () => {
    const r = await open(SEA);
    const { main, controller, actions } = r;
    const a = r.current();
    await actions.newArticle();
    const b = r.current();
    actions.changeTitle('另一篇');
    await actions.selectArticle(a);
    select(r, '海浪');
    actions.annotate();
    controller.writeNote('写到一');
    const gate = main.gateReply('getArticle');
    const going = actions.selectArticle(b);
    await gate.arrived;
    controller.writeNote('写到一半');
    gate.release();
    await going;
    expect(r.current()).toBe(b);
    expect(controller.getNotes()).toMatchObject({ count: 0, writing: null });
    await main.settle();
    expect(inMain(r, a).map((n) => n.text)).toEqual(['写到一半']);
    expect(inMain(r, b)).toEqual([]);
    await actions.selectArticle(a);
    expect(await shown(r)).toEqual([['海浪', '写到一半']]);
  });

  it('离开再回来，之前的撤销照样把批注带回原处；只是看看，哪一篇都不会变成“未保存”', async () => {
    const r = await open(SEA, LIN);
    const { main, controller, actions } = r;
    const a = r.current();
    select(r, '听了一下午的海浪');
    annotate(r, '想法');
    select(r, '听了一下午的海浪');
    controller.editor.commands.deleteSelection();
    await main.settle();
    await actions.saveFile();
    await actions.newArticle();
    actions.changeTitle('另一篇');
    await main.settle();
    await actions.saveFile();
    await actions.selectArticle(a);
    expect(await shown(r)).toEqual([['[没了：听了一下午的海浪]', '想法']]);
    controller.pointAtNote(controller.getNotes().groups[0]!.notes[0]!.id);
    controller.pointAtNote(null);
    controller.editor.commands.selectAll();
    await main.settle();
    expect(r.getState().info?.dirty).toBe(false);
    controller.undo();
    expect(await shown(r)).toEqual([['听了一下午的海浪', '想法']]);
  });

  it('同步被拒绝：批注留在窗口里，状态栏一直提示；切走再回来还在，之后补交成功', async () => {
    const r = await open(SEA);
    const { main, controller, actions } = r;
    const a = r.current();
    await actions.newArticle();
    actions.changeTitle('另一篇');
    const b = r.current();
    await actions.selectArticle(a);
    await main.settle();
    const real = main.handlers.updateArticle!;
    main.handlers.updateArticle = (id: string, input: ArticleInput) => {
      if (input.notes) throw new Error('拒收');
      return real(id, input);
    };
    select(r, '海浪');
    annotate(r, '想法');
    await main.settle();
    expect(controller.isUnsynced(a)).toBe(true);
    await actions.selectArticle(b);
    await actions.selectArticle(a);
    expect(await shown(r)).toEqual([['海浪', '想法']]);
    main.handlers.updateArticle = real;
    await controller.flush();
    expect(controller.hasUnsynced).toBe(false);
    expect(inMain(r, a)).toMatchObject([{ text: '想法', passage: { quote: '海浪' } }]);
  });

  it('批注没有交成之后又打了字（批注本身没有再变）：恢复之后，批注和字一起补交', async () => {
    const r = await open(SEA);
    const { main, controller } = r;
    const a = r.current();
    const real = main.handlers.updateArticle!;
    main.handlers.updateArticle = () => {
      throw new Error('拒收');
    };
    annotate(r, '整篇的想法');
    await controller.flush();
    controller.editor.commands.setTextSelection(1);
    typeText(controller, '补一句。');
    main.handlers.updateArticle = real;
    await controller.flush();
    expect(controller.hasUnsynced).toBe(false);
    expect(inMain(r).map((n) => n.text)).toEqual(['整篇的想法']);
    expect(main.text(a)).toBe(`补一句。${SEA}`);
  });

  it('保存时正在写：写到那一刻的都存进去；接着写完，剩下的算没保存。放弃修改，批注回到保存时的样子', async () => {
    const r = await open(SEA);
    const { main, controller, actions } = r;
    select(r, '海浪');
    actions.annotate();
    controller.writeNote('写了一半 ');
    expect(await actions.saveFile()).toBe(true);
    expect(r.getState().info?.dirty).toBe(false);
    expect(controller.getNotes().writing).not.toBeNull();
    controller.finishNote(); // 只去掉末尾的空格：存着的本来就没有它，不算改动
    await main.settle();
    expect(r.getState().info?.dirty).toBe(false);
    controller.editNote(controller.getNotes().groups[0]!.notes[0]!.id);
    controller.writeNote('写了一半，又接着写');
    controller.finishNote();
    main.confirmAnswers.push(0);
    await actions.revertFile();
    await main.settle();
    expect(await shown(r)).toEqual([['海浪', '写了一半']]);
  });

  it('刚打开一篇文章就把它仅有的一条批注删掉：主进程那边也没有了', async () => {
    const r = (rig = await bootRenderer((main, categoryId) => {
      const { id } = main.vault.createArticle({ categoryId, title: '甲', doc: paraDoc(SEA) }, 1000);
      main.vault.updateArticle(id, { notes: [{ id: 'n', text: '想法', createdAt: 1, editedAt: 1, passage: null }] }, 1000);
    }));
    expect(await shown(r)).toEqual([['[整篇]', '想法']]);
    r.main.confirmAnswers.push(0);
    await r.actions.deleteNote('n');
    await r.main.settle();
    expect(inMain(r)).toEqual([]);
  });

  it('回到一篇开过的文章，窗口里留着的批注和主进程的对不上：以主进程的为准', async () => {
    const r = await open(SEA);
    const { main, actions } = r;
    const a = r.current();
    annotate(r, '想法');
    await actions.newArticle();
    actions.changeTitle('另一篇');
    await main.settle();
    main.vault.updateArticle(a, { notes: [{ ...inMain(r, a)[0]!, text: '主进程里的' }] }, Date.now());
    await actions.selectArticle(a);
    expect(await shown(r)).toEqual([['[整篇]', '主进程里的']]);
  });

  it('新文章里只写了批注：离开它，它还在', async () => {
    const r = await open(SEA);
    const a = r.current();
    await r.actions.newArticle();
    const b = r.current();
    annotate(r, '该写点什么');
    await r.actions.selectArticle(a);
    await r.main.settle();
    expect(r.main.vault.hasArticle(b)).toBe(true);
    expect(inMain(r, b).map((n) => n.text)).toEqual(['该写点什么']);
  });

  it('恢复数据是在另一版文件上写的，记着的位置对不上：靠那段话的文字重新找到它，也不因此变成“未保存”', async () => {
    const passage = (quote: string, at: number, before: string, after: string): Note['passage'] => ({ quote, before, after, at });
    const at = SEA.indexOf('听了一下午的海浪');
    const note = (id: string, p: Note['passage']): Note => ({ id, text: id, createdAt: 1, editedAt: 1, passage: p });
    const r = (rig = await bootRenderer((main, categoryId) => {
      const { id } = main.vault.createArticle({ categoryId, title: '甲', doc: paraDoc(`后来在开头加了一句。${SEA}`) }, 1000);
      main.vault.updateArticle(
        id,
        {
          notes: [
            note('moved', passage('听了一下午的海浪', at, SEA.slice(0, at), SEA.slice(at + 8))),
            note('gone', passage('没有这句话', 3, '', '')),
          ],
        },
        1000,
      );
    }));
    expect(await shown(r)).toEqual([
      ['听了一下午的海浪', 'moved'],
      ['[没了：没有这句话]', 'gone'],
    ]);
    r.controller.editor.commands.selectAll();
    await r.main.settle();
    expect(r.getState().info?.dirty).toBe(false);
  });
});

describe('查找', () => {
  it('⌘F 也找批注，按页面上的先后排；在所有文章里搜到几处，这里就是几处；替换只换正文', async () => {
    const r = await open('海在这里', '海在那里', '没有');
    const { main, controller, actions } = r;
    select(r, '海在这里');
    annotate(r, '看海去，海');
    annotate(r, '整篇都在说海');
    await main.settle();
    controller.find('海', {});
    await tick();
    /** 现在是第几处；在批注里的话，是哪条、其中第几处。 */
    const seen = async (): Promise<unknown[]> => {
      await tick();
      const { findActive, findCount, notes } = controller.getSnapshot();
      return [`${findActive + 1}/${findCount}`, ...notes.groups.flatMap((g) => g.notes.filter((n) => n.foundActive >= 0).map((n) => `${n.text}:${n.foundActive}`))];
    };
    const hit = main.handlers.search!({ query: '海', options: {} }) as { hits: { count: number; noteCount: number }[] };
    expect(hit.hits[0]).toMatchObject({ count: 2, noteCount: 3 });
    expect(controller.getSnapshot().findCount).toBe(5);

    controller.find('海', {}, 0);
    expect(await seen()).toEqual(['1/5']);
    controller.findStep(1);
    expect(await seen()).toEqual(['2/5', '看海去，海:0']);
    controller.findStep(1);
    expect(await seen()).toEqual(['3/5', '看海去，海:1']);
    expect(controller.replaceOne('山')).toBe(false); // 这一处在批注里：不换，走到下一处
    expect(await seen()).toEqual(['4/5']);
    expect(controller.replaceOne('山')).toBe(true);
    expect(r.screen()).toBe('海在这里\n山在那里\n没有');
    expect(controller.replaceEvery('山')).toBe(1);
    expect(r.screen()).toBe('山在这里\n山在那里\n没有');
    expect((await shown(r)).flat()).toEqual(['山在这里', '看海去，海', '[整篇]', '整篇都在说海']);

    // 收起批注（只看原文）：不找它们
    actions.toggleNotes();
    await tick();
    expect(controller.getSnapshot().findCount).toBe(0);
    actions.toggleNotes();
    await tick();
    expect(controller.getSnapshot().findCount).toBe(3);
  });

  it('收起批注之后换文章：开过的、没开过的也都收着；再显示出来，都显示', async () => {
    const r = await open(SEA);
    const { actions } = r;
    const a = r.current();
    const { notesIn } = await import('../../src/renderer/src/editor/notes');
    const drawn = (): boolean => notesIn(r.controller.editor.state).deco.find().length > 0;
    select(r, '海浪');
    annotate(r, '想法');
    await actions.newArticle();
    typeText(r.controller, LIN);
    const b = r.current();
    select(r, '小林');
    annotate(r, '想法');
    expect(drawn()).toBe(true);
    actions.toggleNotes();
    for (const id of [a, b, a]) {
      await actions.selectArticle(id);
      expect(drawn()).toBe(false);
    }
    actions.toggleNotes();
    for (const id of [b, a]) {
      await actions.selectArticle(id);
      expect(drawn()).toBe(true);
    }
  });

  it('正文里有几处一模一样的话，前后文也都一样：认离原来最近的那一处', async () => {
    const { findAgain } = await import('../../src/renderer/src/editor/passage');
    const line = '今天也去了海边散步，回来的时候天已经全黑了。';
    const text = `${line}\n`.repeat(5);
    const at = (n: number): number => n * (line.length + 1) + line.indexOf('天已经');
    const passage = { quote: '天已经全黑了', before: text.slice(at(1) - 24, at(1)), after: text.slice(at(1) + 6, at(1) + 30) };
    for (const n of [1, 2, 3]) {
      expect(findAgain(text, passage, at(n), () => null)).toBe(at(n));
      expect(findAgain(text, passage, at(n) + 5, () => null)).toBe(at(n));
    }
    expect(findAgain(text, passage, at(1), (i) => (i === at(1) ? false : null))).toBe(at(2)); // 说了不是它的那一处不算
    expect(findAgain(text, { ...passage, quote: '天已经亮了' }, at(1), () => null)).toBeNull();
    // 前后文只对上几个字，不够；那段话自己就很长，才够
    const other = (quote: string): number | null => findAgain(`昨天很冷。${quote}明天再说。`, { quote, before: '前天很冷。', after: '后天再说。' }, 0, () => null);
    expect(other('天全黑了')).toBeNull();
    expect(other('回来的时候天已经全黑了')).toBe(5);
    // 正文开头的“今天”：前面没有字，不能算“前面都一样”
    expect(findAgain('今天下雨了。', { quote: '今天', before: '', after: '心情不错，去了海边。' }, 0, () => null)).toBeNull();
    // 每天同样的格式，两头各有几个字一样，合起来不少，可是哪一头都不是从头到尾一样
    const day = (name: string): string => `${name}的三件事和心情：很好，天气和身体也都很好，${name}就这样`;
    const at1 = day('周一').indexOf('很好');
    const monday = { quote: '很好', before: day('周一').slice(0, at1), after: day('周一').slice(at1 + 2, at1 + 26) };
    expect(findAgain(`前言\n${day('周二')}`, monday, 0, () => null)).toBeNull();
  });

  it('收起批注时写一条、或者点开一个在批注里搜到的结果：批注都显示出来', async () => {
    const r = await open(SEA);
    const { main, actions, getState } = r;
    const a = r.current();
    actions.toggleNotes();
    expect(getState().prefs.showNotes).toBe(false);
    annotate(r, '告别');
    expect(getState().prefs.showNotes).toBe(true);
    await main.settle();
    actions.toggleNotes();
    actions.setQuery('告别');
    await main.settle();
    await actions.openFromList(a);
    expect(getState().prefs.showNotes).toBe(true);
    await main.settle();
    expect(main.prefs.showNotes).toBe(true);
  });
});
