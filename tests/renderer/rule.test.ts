/**
 * 横线（规则见 editor/rule.ts）：打减号、点按钮放进来，放在哪儿；删除，复制、粘贴；它下面总有一行；它不是字；选中着它打字。
 * 鼠标点选、拖动，真实的键盘和输入法见 tests/e2e/rule.e2e.ts。
 */

import { closeHistory } from '@tiptap/pm/history';
import { Fragment, Slice } from '@tiptap/pm/model';
import { NodeSelection } from '@tiptap/pm/state';
import { afterEach, expect, it } from 'vitest';
import { docToText } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, caretIn, copyPaste, fromWeb, levels, paste, pasteRich, pickFigure, press, selectFrom, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const line = (text: string): DocJson => ({ type: 'paragraph', attrs: { textAlign: 'center' }, ...(text && { content: [{ type: 'text', text }] }) });
const rule: DocJson = { type: 'horizontalRule' };

/**
 * 新建一篇文章，正文写成一行：空格隔开一块一块，“――”是横线，“□”是空行，前面有“•”的是列表的一项，别的是一段居中的字；
 * “|”是光标，“[――]”是选中的横线。screen 把正文现在的样子写成同样的写法，物体写成“图”。
 */
async function page(text: string): Promise<{ r: Rig; screen: () => string }> {
  const r = (rig ??= await bootRenderer());
  await r.actions.newArticle();
  const { editor } = r.controller;
  const blocks = text.replace(/[|[\]]/g, '').match(/•\S*( •\S*)*|\S+|(?<= |^)(?= |$)/g)!;
  const doc = blocks.map((b) => (b === '――' ? rule : b[0] === '•' ? levels(b) : line(b === '□' ? '' : b)));
  editor.view.dispatch(editor.state.tr.replaceWith(0, editor.state.doc.content.size, Fragment.fromJSON(editor.schema, doc)));
  editor.view.dispatch(closeHistory(editor.state.tr));

  const screen = (): string => {
    const { doc, selection } = editor.state;
    const out: string[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name === 'horizontalRule') out.push(selection instanceof NodeSelection && selection.from === pos ? '[――]' : '――');
      if (node.type.name === 'figure') out.push('图');
      if (!node.isTextblock) return node.type.name !== 'figure';
      const at = selection.from - pos - 1;
      const words = node.textContent;
      const here = selection.empty && at >= 0 && at <= words.length;
      out.push('•'.repeat(doc.resolve(pos).depth / 2) + (here ? `${words.slice(0, at)}|${words.slice(at)}` : words || '□'));
      return false;
    });
    return out.join(' ');
  };
  if (text.includes('[')) pickFigure(r, blocks.indexOf('――'));
  else for (let at = 1; screen() !== text && at < editor.state.doc.content.size; at++) if (editor.state.doc.resolve(at).parent.isTextblock) editor.commands.setTextSelection(at);
  expect(screen()).toBe(text.includes('|') || text.includes('[') ? text : screen());
  return { r, screen };
}

/** 每一行：原来的样子、做完 act 的样子；每一次都是撤销一步就回去。 */
async function each(act: (r: Rig) => unknown, cases: readonly (readonly [string, string])[]): Promise<void> {
  for (const [before, after] of cases) {
    const { r, screen } = await page(before);
    const { doc } = r.controller.editor.state;
    act(r);
    expect(screen(), before).toBe(after);
    r.controller.editor.state.doc.check();
    if (!r.controller.editor.state.doc.eq(doc)) r.controller.undo();
    expect(r.controller.editor.state.doc.eq(doc), before).toBe(true);
  }
}

it('一行里只有三个（再多几个也行）减号，按回车：换成横线，光标在它下面的空行上；撤销一步，减号还在。少于三个、旁边还有字、在列表里的，还是减号', async () => {
  await each((r) => press(r, 'Enter') || r.controller.editor.commands.splitBlock(), [
    ['甲 ---|', '甲 ―― |'],
    ['-----| 乙', '―― | 乙'],
    ['甲 --|', '甲 -- |'],
    ['甲---|', '甲--- |'],
    ['---|甲', '--- |甲'],
    ['--|-', '-- |-'],
    ['•---|', '•--- •|'],
  ]);
  // 接着打的字，对齐和格式都和打减号时一样；换成横线独占一步撤销
  const { r, screen } = await page('|');
  r.controller.toggle('bold');
  for (const act of [() => typeText(r.controller, '---'), () => press(r, 'Enter'), () => typeText(r.controller, '接着写')]) act();
  expect(r.controller.editor.getJSON().content).toEqual([rule, { ...line('接着写'), content: [{ type: 'text', text: '接着写', marks: [{ type: 'bold' }] }] }]);
  r.controller.undo();
  expect(screen()).toBe('―― |');
  r.controller.undo();
  expect(screen()).toBe('---|');
});

it('点按钮：放在光标处，和放图片一样——在一段话中间就从那里分开，段首放在前面，段末、空行放在后面，列表从那里断开；选中着一条的，放在它后面', async () => {
  await each((r) => r.controller.insertRule(), [
    ['甲|乙', '甲 ―― |乙'],
    ['|甲', '―― |甲'],
    ['甲|', '甲 ―― |'],
    ['甲 | 乙', '甲 ―― | 乙'],
    ['•一 •二|二 •三', '•一 •二 ―― •|二 •三'],
    ['甲 [――] 乙', '甲 ―― ―― | 乙'],
  ]);
  // 选中着一条横线放图片，也是放在它后面
  const { r, screen } = await page('甲 [――] 乙');
  const { id } = await r.main.session.addImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  r.controller.finishInsert(r.controller.beginInsert()!, [{ id, width: 1, height: 1 }]);
  expect(screen()).toBe('甲 ―― 图 | 乙');
});

it('在它下面一行的开头按退格，一下就删掉，那一行有没有字都一样；在它上面一行的末尾按删除键也是。选中了它，按退格、删除、直接打字都行，按 Tab 不动它', async () => {
  await each((r) => press(r, 'Backspace'), [
    ['甲 ―― |乙', '甲 |乙'],
    ['甲 ―― | 乙', '甲 | 乙'],
    ['甲 ―― |', '甲 |'],
    ['甲 [――] 乙', '甲 |乙'],
    ['甲 ―― •|一', '甲 ―― |一'], // 列表的一项开头，先去掉圆点
  ]);
  await each((r) => press(r, 'Delete'), [['甲| ―― 乙', '甲| 乙'], ['甲 [――] 乙', '甲 |乙']]);
  await each((r) => press(r, 'Tab'), [['甲 [――] 乙', '甲 [――] 乙']]);
  await each((r) => typeText(r.controller, '新'), [['甲 [――] 乙', '甲 新| 乙'], ['[――] □', '新| □']]);
});

it('它旁边的整个列表选中着删掉：光标到横线下面，不会选中横线、让接着打的字把它换掉；下面没有字了就补一行', async () => {
  const erase = (r: Rig) => (selectFrom(r, '一二', 0, '三四', 2), press(r, 'Backspace') || r.controller.editor.commands.deleteSelection());
  await each(erase, [['甲 •一二 •三四 ―― 乙', '甲 ―― |乙'], ['•一二 •三四 ―― □', '―― |'], ['•一二 •三四 ―― ―― 乙', '―― ―― |乙'], ['―― •一二 •三四', '―― |']]);
});

it('复制的横线，粘贴成纯文本也还在；在文末粘贴，光标到它下面新的一行；光标在表格里，放到表格后面', async () => {
  const pasteAt = (needle: string, offset: number) => (r: Rig) => {
    pickFigure(r, 1);
    copyPaste(r, () => caretIn(r, needle, offset));
    expect(r.controller.getSnapshot().paste).toBeNull(); // 没有“带格式”可换
  };
  await each(pasteAt('戊己', 1), [['甲 ―― 戊己', '甲 ―― 戊 ―― |己'], ['甲 ―― •戊己 •庚', '甲 ―― •戊 ―― •|己 •庚']]);
  await each(pasteAt('戊己', 2), [['甲 ―― 戊己', '甲 ―― 戊己 ―― |'], ['甲 ―― •戊己', '甲 ―― •戊己 ―― |']]);
  await each((r) => (selectFrom(r, '甲乙', 1, '丙丁', 1), copyPaste(r, () => caretIn(r, '戊己', 1))), [['甲乙 ―― 丙丁 戊己', '甲乙 ―― 丙丁 戊乙 ―― 丙|己']]);

  const { r, screen } = await page('甲 ―― |');
  r.controller.insertTable(1, 1);
  typeText(r.controller, '格子');
  pasteAt('格子', 1)(r);
  expect(screen()).toBe('甲 ―― 图 ―― |');
});

it('和它一起选中的段落，点列表按钮不动，对齐也不变：列表里放不下横线', async () => {
  const { r } = await page('甲乙 ―― 丙丁');
  const { doc } = r.controller.editor.state;
  selectFrom(r, '甲乙', 1, '丙丁', 1);
  r.controller.toggle('bulletList');
  expect(r.controller.editor.state.doc.eq(doc)).toBe(true);
});

it('网页上的横线：粘贴成纯文本没有它，改成带格式才有', async () => {
  const { r, screen } = await page('甲|乙');
  const web = Slice.maxOpen(Fragment.fromJSON(r.controller.editor.schema, [line('一'), rule, line('二')]), false);
  paste(r, web, fromWeb('一\n\n二'));
  expect(screen()).toBe('甲一 二|乙');
  r.controller.undo();
  pasteRich(r, web, fromWeb('一\n\n二'));
  expect(screen()).toBe('甲一 ―― 二|乙');
});

it('它不是字：不计字数，纯文字里没有它；选中它写批注，批的是整篇；引用跨过它的一段话，还找得回来。可它是内容：只有一条横线的新文章不算空白', async () => {
  const { r } = await page('甲乙 [――] 丙丁');
  const { controller, main } = r;
  controller.annotate();
  controller.writeNote('感想');
  controller.finishNote();
  selectFrom(r, '甲乙', 1, '丙丁', 1);
  controller.annotate();
  controller.writeNote('这两句');
  controller.finishNote();
  expect(controller.notes.map((n) => n.passage && [n.passage.quote, n.passage.at])).toEqual([null, ['乙\n丙', 1]]);
  selectFrom(r, '甲乙', 1, '丙丁', 1);
  expect(controller.copyCitation()).toBe('passage');
  expect(controller.getSnapshot().heldCite!.quote).toBe('乙\n丙');
  expect(controller.showPassage(controller.getSnapshot().heldCite!)).toBe(true);
  await controller.flush();
  expect([controller.getSnapshot().words, main.vault.getMeta(r.current()).words, docToText(main.vault.getDoc(r.current()))]).toEqual([4, 4, '甲乙\n丙丁']);

  await r.actions.newArticle();
  const id = r.current();
  controller.insertRule();
  await r.actions.newArticle();
  expect(main.vault.getDoc(id).content!.map((n) => n.type)).toEqual(['horizontalRule', 'paragraph']);
});
