/**
 * 聊天记录的规则：插入（几条消息、各是谁说的）；写起来像在聊天软件里打字（回车、Tab、退格、删除键）；菜单上的操作；
 * 标在消息上面的日期和时间；里外粘贴各成什么样子；和主进程的同步、字数，空白草稿，只读。所有物体共同的规则见 figures.test.ts。
 * 气泡的样子、鼠标、填日期和时间的输入框、输入法、真实的剪贴板见 tests/e2e/chat.e2e.ts。
 */

import { Fragment, Slice } from '@tiptap/pm/model';
import { afterEach, expect, it } from 'vitest';
import { countText, docToText } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { blockAt, bootRenderer, caretIn, copyPaste, paste, pickFigure, press, rangeOf, select, selectFrom, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 一段文字，换行写成 ⏎。 */
const inline = (node: DocJson | undefined): string => (node?.content ?? []).map((c) => (c.type === 'hardBreak' ? '⏎' : (c.text ?? ''))).join('');

/** 标着的时间，只写几点几分（下面都是同一天）。 */
const clock = (m: DocJson): string => (m.attrs!.time ? (m.attrs!.time as string).slice(11, 16) : '');

/** 正文最外层的大样。聊天记录是一个数组：名字，一条条消息（“<”对方说的，“>”我说的，标着时间的写在前面），有题注的话最后是“#题注”。 */
function outline(doc: DocJson): (string | string[])[] {
  return (doc.content ?? []).map((n) => {
    if (n.type !== 'figure') return n.type === 'paragraph' ? `p:${inline(n)}` : n.type;
    const [body, caption] = n.content!;
    if (body!.type !== 'chat') return body!.type;
    const [name, ...messages] = body!.content!;
    return [inline(name), ...messages.map((m) => clock(m) + (m.attrs!.side === 'me' ? '>' : '<') + inline(m)), ...(caption!.content ? [`#${inline(caption)}`] : [])];
  });
}

/** 新建一篇文章，先写一段“上面”，再放一段聊天记录：名字，一条条消息（“<”“>”开头）；光标停在最后一条的末尾。 */
async function chatEntry(name: string, ...lines: string[]) {
  const r = (rig ??= await bootRenderer());
  await r.actions.newArticle();
  const id = r.current();
  typeText(r.controller, '上面');
  r.controller.insertChat(lines.map((l) => (l.startsWith('>') ? 'me' : 'them')));
  if (name) typeText(r.controller, name);
  for (const line of lines) {
    press(r, 'Enter');
    if (line.length > 1) typeText(r.controller, line.slice(1));
  }
  return {
    r,
    id,
    screen: () => outline(r.controller.editor.getJSON() as DocJson),
    /** 只看第一段聊天记录。 */
    chat: () => outline(r.controller.editor.getJSON() as DocJson).find(Array.isArray),
    stored: () => outline(r.main.vault.getDoc(id)),
  };
}

/** 工具栏、状态栏看到的状态（编辑之后下一刻才更新）。 */
async function snapshot(r: Rig): Promise<ReturnType<Rig['controller']['getSnapshot']>> {
  await Promise.resolve();
  return r.controller.getSnapshot();
}

/** 光标（选区）现在在哪一段文字里、第几个字。 */
function caret(r: Rig): string {
  const { $from, $to, empty } = r.controller.editor.state.selection;
  const at = ($pos: typeof $from): string => `${$pos.parent.type.name}“${$pos.parent.textContent}”${$pos.parentOffset}`;
  return empty ? at($from) : `${at($from)} – ${at($to)}`;
}

// ---------------------------------------------------------------------------
// 插入、写
// ---------------------------------------------------------------------------

it('插入：选了几条、各是谁说的就是什么样，光标在名字里；接着往下写，写到哪儿同步到哪儿；插入本身是一步撤销', async () => {
  const { r, screen, stored } = await chatEntry('');
  r.controller.undo(); // chatEntry 放的那段空的
  expect(screen()).toEqual(['p:上面']);
  r.controller.insertChat(['them', 'me', 'me']);
  expect(screen()).toEqual(['p:上面', ['', '<', '>', '>'], 'p:']);
  expect(caret(r)).toBe('chatName“”0');

  typeText(r.controller, '小林');
  press(r, 'Enter');
  typeText(r.controller, '到了吗');
  press(r, 'Enter'); // 下一条本来空着：就写它
  typeText(r.controller, '还有两站');
  await r.main.settle();
  expect(screen()).toEqual(['p:上面', ['小林', '<到了吗', '>还有两站', '>'], 'p:']);
  expect(stored()).toEqual(screen());
});

it('回车：写完一条到下一条，下一条不是空的就在中间加一条同一个人说的；在一条中间就分成两条；空着的最后一条上按，到物体下面接着写', async () => {
  const { r, screen, chat } = await chatEntry('小林', '<到了吗', '>还有两站');
  press(r, 'Enter');
  typeText(r.controller, '马上');
  expect(chat()).toEqual(['小林', '<到了吗', '>还有两站', '>马上']);
  caretIn(r, '到了吗', 3);
  press(r, 'Enter');
  typeText(r.controller, '人呢');
  expect(chat()).toEqual(['小林', '<到了吗', '<人呢', '>还有两站', '>马上']);
  caretIn(r, '还有两站', 2);
  press(r, 'Enter');
  expect(chat()).toEqual(['小林', '<到了吗', '<人呢', '>还有', '>两站', '>马上']);
  expect(caret(r)).toBe('chatMessage“两站”0');

  // 说完了：空着的那条去掉，用下面本来就有的空行
  caretIn(r, '马上', 2);
  press(r, 'Enter');
  press(r, 'Enter');
  typeText(r.controller, '下面');
  expect(screen().slice(2)).toEqual(['p:下面']);
  expect(chat()!.at(-1)).toBe('>马上');
  // 下面不是空行：另起一段
  caretIn(r, '马上', 2);
  press(r, 'Enter');
  press(r, 'Enter');
  typeText(r.controller, '中间');
  expect(screen().slice(2)).toEqual(['p:中间', 'p:下面']);
});

it('只有一条消息、还空着：回车到下面去，这一条留着（至少要有一条）', async () => {
  const { r, screen } = await chatEntry('小林', '>');
  press(r, 'Enter');
  expect(caret(r)).toBe('paragraph“”0');
  expect(screen()).toEqual(['p:上面', ['小林', '>'], 'p:']);
});

it('回车带着正在用的格式：加粗着写，下一条还是加粗的', async () => {
  const { r } = await chatEntry('小林', '<');
  r.controller.toggle('bold');
  typeText(r.controller, '一');
  press(r, 'Enter');
  typeText(r.controller, '二');
  expect(r.controller.editor.state.doc.nodeAt(rangeOf(r, '二').from)!.marks.map((m) => m.type.name)).toEqual(['bold']);
});

it('选中了两个人各说的一截，按回车：删掉选中的字，后半截还是原来那个人说的', async () => {
  const { r, chat } = await chatEntry('小林', '<一二三', '>四五六');
  selectFrom(r, '一二三', 1, '四五六', 2);
  press(r, 'Enter');
  expect(chat()).toEqual(['小林', '<一', '>六']);
  expect(caret(r)).toBe('chatMessage“六”0');
});

it('选中的一头在聊天记录外面，按回车：里面剩下的还是那个人说的，外面剩下的还在外面', async () => {
  const { r, screen } = await chatEntry('小林', '<一二三', '>四五六');
  r.controller.editor.commands.setTextSelection(r.controller.editor.state.doc.content.size - 1);
  typeText(r.controller, '下面');
  r.controller.closeUndoGroup();
  selectFrom(r, '一二三', 1, '下面', 1);
  press(r, 'Enter');
  expect(screen()).toEqual(['p:上面', ['小林', '<一'], 'p:面']);
  expect(caret(r)).toBe('paragraph“面”0');
  r.controller.undo();
  selectFrom(r, '上面', 1, '四五六', 2);
  press(r, 'Enter');
  expect(screen()).toEqual(['p:上', ['', '>六'], 'p:下面']); // 名字也选中了
  expect(caret(r)).toBe('chatMessage“六”0');
});

it('Tab：换成另一个人说的，光标不动；选中几条就换这几条；在名字里是到第一条。⇧Tab 一样', async () => {
  const { r, chat } = await chatEntry('小林', '<一', '>二', '<三');
  caretIn(r, '一', 1);
  press(r, 'Tab');
  expect(chat()).toEqual(['小林', '>一', '>二', '<三']);
  expect(caret(r)).toBe('chatMessage“一”1');
  selectFrom(r, '二', 0, '三', 1);
  press(r, 'Tab', true);
  expect(chat()).toEqual(['小林', '>一', '<二', '>三']);
  caretIn(r, '小林', 1);
  press(r, 'Tab');
  expect(caret(r)).toBe('chatMessage“一”0');
  expect(chat()).toEqual(['小林', '>一', '<二', '>三']);
});

it('退格、删除键按在一条的头尾：空着的那条去掉；同一个人说的并成一条；不是同一个人说的、和名字之间，什么都不动', async () => {
  const { r, chat } = await chatEntry('小林', '<一', '<二', '>三', '>');
  const all = ['小林', '<一', '<二', '>三', '>'];
  const at = (text: string, offset: number, key: 'Backspace' | 'Delete'): void => {
    caretIn(r, text, offset);
    expect(press(r, key)).toBe(true); // 都要接下来：漏给浏览器自己删，它会去动气泡的结构
  };
  at('小林', 2, 'Delete');
  at('小林', 0, 'Backspace');
  at('一', 0, 'Backspace');
  at('二', 1, 'Delete');
  at('三', 0, 'Backspace');
  expect(chat()).toEqual(all);

  at('三', 1, 'Delete'); // 下一条空着
  expect(chat()).toEqual(['小林', '<一', '<二', '>三']);
  at('三', 1, 'Delete'); // 最后一条的末尾：题注并不进来
  expect(chat()).toEqual(['小林', '<一', '<二', '>三']);
  at('二', 0, 'Backspace');
  expect(chat()).toEqual(['小林', '<一二', '>三']);
  expect(caret(r)).toBe('chatMessage“一二”1');

  // 在空着的那条里按：去掉它自己，光标到上一条末尾
  caretIn(r, '一二', 2);
  r.controller.chatCommand('meBelow');
  expect(chat()).toEqual(['小林', '<一二', '>', '>三']);
  press(r, 'Backspace');
  expect(chat()).toEqual(['小林', '<一二', '>三']);
  expect(caret(r)).toBe('chatMessage“一二”2');
});

// ---------------------------------------------------------------------------
// 菜单上的操作、对齐
// ---------------------------------------------------------------------------

it('菜单：上、下插入各是谁说的，换人说，删掉一条或选中的几条，至少留一条；每样是一步撤销；删除聊天记录连同题注', async () => {
  const { r, screen, chat } = await chatEntry('小林', '<一', '>二');
  const state = async (): Promise<unknown> => (await snapshot(r)).chat;
  caretIn(r, '一', 0);
  expect(r.controller.chatCommand('meAbove')).toBe(true);
  typeText(r.controller, '零');
  caretIn(r, '二', 0);
  r.controller.chatCommand('themBelow');
  expect(chat()).toEqual(['小林', '>零', '<一', '>二', '<']);
  r.controller.undo();
  expect(chat()).toEqual(['小林', '>零', '<一', '>二']);

  // 在名字里：只能在它下面插
  caretIn(r, '小林', 1);
  expect(await state()).toEqual({ message: false, deletable: false });
  for (const op of ['themAbove', 'switchSide', 'editTime', 'deleteMessage'] as const) expect(r.controller.chatCommand(op)).toBe(false);
  r.controller.chatCommand('themBelow');
  expect(chat()).toEqual(['小林', '<', '>零', '<一', '>二']);
  r.controller.chatCommand('deleteMessage');
  expect(caret(r)).toBe('chatMessage“零”0');

  selectFrom(r, '零', 0, '一', 1);
  r.controller.chatCommand('deleteMessage');
  expect(chat()).toEqual(['小林', '>二']);
  expect(await state()).toEqual({ message: true, deletable: false });
  expect(r.controller.chatCommand('deleteMessage')).toBe(false);

  r.controller.chatCommand('deleteChat');
  expect(screen()).toEqual(['p:上面', 'p:']);
  expect(await state()).toBeNull();
});

it('对齐：光标在一条消息里，动的是整段聊天记录；列表按钮在里面、或者选区带上了它的时候，什么都不动', async () => {
  const { r, chat, screen } = await chatEntry('小林', '<一', '>二');
  r.controller.setAlign('left');
  expect(blockAt(r, 1).node.attrs.align).toBe('left');
  r.controller.toggle('bulletList');
  r.controller.editor.commands.selectAll();
  r.controller.toggle('orderedList');
  expect(chat()).toEqual(['小林', '<一', '>二']);
  expect(screen()).toHaveLength(3);
});

// ---------------------------------------------------------------------------
// 日期和时间
// ---------------------------------------------------------------------------

const at = (time: string): string => `2026-12-05T${time}:00`;

it('标日期和时间：一格一格地填，合起来是一步撤销，和前后打的字分开；不算字数，存进主进程', async () => {
  const { r, id, chat, stored } = await chatEntry('小林', '<到了吗', '>还有两站');
  await r.main.settle();
  const { words } = r.main.vault.getMeta(id);
  r.controller.toggle('bold');
  r.stamp(null, at('18:03'), at('18:30'));
  expect(chat()).toEqual(['小林', '<到了吗', '18:30>还有两站']);
  typeText(r.controller, '路');
  expect(r.controller.editor.state.selection.$from.marks()).toHaveLength(1); // 标之前刚点的加粗还算数
  r.controller.undo();
  expect(chat()).toEqual(['小林', '<到了吗', '18:30>还有两站']);
  await r.main.settle();
  expect(stored()[1]).toEqual(chat());
  expect(r.main.vault.getMeta(id).words).toBe(words);
  r.controller.undo();
  expect(chat()).toEqual(['小林', '<到了吗', '>还有两站']);
  r.controller.redo();

  // 选着几条来标：标的是头一条，光标收到它的末尾，接着打的字不会把选中的换掉
  selectFrom(r, '到了吗', 0, '还有两站', 2);
  r.stamp(at('18:20'));
  typeText(r.controller, '？');
  expect(chat()).toEqual(['小林', '18:20<到了吗？', '18:30>还有两站']);
  r.controller.undo();
  r.controller.undo();
  caretIn(r, '还有两站', 0);

  // 标着的再改、再去掉。改成一样的，不留下撤销的一步
  r.stamp(at('18:30'));
  r.stamp(null, at('19:00'));
  r.stamp(null);
  expect(chat()!.at(-1)).toBe('>还有两站');
  r.controller.undo();
  expect(chat()!.at(-1)).toBe('19:00>还有两站');
  r.controller.undo();
  expect(chat()!.at(-1)).toBe('18:30>还有两站');
  r.controller.undo();
  expect(chat()!.at(-1)).toBe('>还有两站');
});

it('时间跟着那一条走：换人、在上方插入都不动它；回车分成两条，留给前半截，在开头按的跟着字走；退格、删除键先去掉挨着的时间', async () => {
  const { r, chat } = await chatEntry('小林', '<一二', '<三四', '>五六');
  for (const [text, time] of [['一二', '18:10'], ['三四', '18:20'], ['五六', '18:30']] as const) {
    caretIn(r, text, 0);
    r.stamp(at(time));
  }
  const all = ['小林', '18:10<一二', '18:20<三四', '18:30>五六'];
  expect(chat()).toEqual(all);
  /** 光标放到 text 的第 offset 个字后面做一件事，看成了什么样，再撤销回去。 */
  const then = (text: string, offset: number, act: () => unknown, want: string[]): void => {
    caretIn(r, text, offset);
    act();
    expect(chat()).toEqual(['小林', ...want]);
    r.controller.undo();
    expect(chat()).toEqual(all);
  };
  then('三四', 1, () => press(r, 'Tab'), ['18:10<一二', '18:20>三四', '18:30>五六']);
  then('三四', 1, () => r.controller.chatCommand('meAbove'), ['18:10<一二', '>', '18:20<三四', '18:30>五六']);
  then('三四', 1, () => press(r, 'Enter'), ['18:10<一二', '18:20<三', '<四', '18:30>五六']);
  then('三四', 2, () => press(r, 'Enter'), ['18:10<一二', '18:20<三四', '<', '18:30>五六']);
  then('三四', 0, () => press(r, 'Enter'), ['18:10<一二', '<', '18:20<三四', '18:30>五六']);
  then('三四', 0, () => press(r, 'Backspace'), ['18:10<一二', '<三四', '18:30>五六']);
  then('一二', 2, () => press(r, 'Delete'), ['18:10<一二', '<三四', '18:30>五六']);
  then('五六', 0, () => press(r, 'Backspace'), ['18:10<一二', '18:20<三四', '>五六']);
  selectFrom(r, '一二', 1, '五六', 1);
  press(r, 'Enter');
  expect(chat()).toEqual(['小林', '18:10<一', '18:30>六']);

  // 空着的那条：先去掉时间，再去掉它自己；按删除键，去掉的是它自己
  r.controller.chatCommand('meBelow');
  r.stamp(at('18:40'));
  press(r, 'Backspace');
  expect(chat()).toEqual(['小林', '18:10<一', '18:30>六', '>']);
  press(r, 'Backspace');
  expect(chat()).toEqual(['小林', '18:10<一', '18:30>六']);
  caretIn(r, '一', 1);
  r.controller.chatCommand('themBelow');
  press(r, 'Delete');
  expect(chat()).toEqual(['小林', '18:10<一', '18:30>六']);
});

it('复制几条消息，时间一起带过去；只复制一条里的几个字，就只是字', async () => {
  const { r, screen, chat } = await chatEntry('小林', '<到了吗', '>还有两站');
  caretIn(r, '到了吗', 0);
  r.stamp(at('18:30'));
  selectFrom(r, '到了吗', 1, '还有两站', 2);
  copyPaste(r, () => caretIn(r, '上面', 2));
  expect(screen()[1]).toEqual(['', '18:30<了吗', '>还有']);
  r.controller.undo();
  select(r, '到了吗');
  copyPaste(r, () => caretIn(r, '还有两站', 4));
  expect(chat()).toEqual(['小林', '18:30<到了吗', '>还有两站到了吗']);
});

it('输入框开着的时候：别处的改动把那一条挪走，标的还是它；那一条删掉了，就不再标；换一篇文章再回来，没有还开着的', async () => {
  const { r, id, chat } = await chatEntry('小林', '<到了吗', '>还有两站');
  const { setTime } = await import('../../src/renderer/src/editor/chat');
  const { view } = r.controller.editor;
  const fill = (time: string): void => {
    const tr = setTime(view.state, at(time));
    if (tr) view.dispatch(tr);
  };
  r.controller.chatCommand('editTime');
  view.dispatch(view.state.tr.insertText('最前面', 1));
  fill('18:30');
  expect(chat()).toEqual(['小林', '<到了吗', '18:30>还有两站']);
  r.controller.chatCommand('deleteMessage');
  fill('18:40');
  expect(chat()).toEqual(['小林', '<到了吗']);

  r.controller.chatCommand('editTime');
  await r.actions.newArticle();
  await r.actions.selectArticle(id);
  fill('18:50');
  expect(chat()).toEqual(['小林', '<到了吗']);
});

// ---------------------------------------------------------------------------
// 复制、粘贴
// ---------------------------------------------------------------------------

it('复制几条消息：粘贴到正文里是一段新的聊天记录；粘贴到一条消息里是接在它后面的几条，各是谁说的不变；粘贴到空着的那条里就顶替它', async () => {
  const { r, screen, chat } = await chatEntry('小林', '<到了吗', '>还有两站', '<好');
  selectFrom(r, '到了吗', 1, '还有两站', 2);
  copyPaste(r, () => caretIn(r, '上面', 2));
  expect(screen()).toEqual(['p:上面', ['', '<了吗', '>还有'], ['小林', '<到了吗', '>还有两站', '<好'], 'p:']);
  r.controller.undo();

  selectFrom(r, '到了吗', 1, '还有两站', 2);
  copyPaste(r, () => caretIn(r, '好', 1));
  expect(chat()).toEqual(['小林', '<到了吗', '>还有两站', '<好', '<了吗', '>还有']);
  expect(caret(r)).toBe('chatMessage“还有”2');

  // 连名字一起复制：名字不是一条消息，不带进来
  press(r, 'Enter');
  const blank = r.controller.editor.state.selection.from;
  selectFrom(r, '小林', 0, '到了吗', 3);
  copyPaste(r, () => r.controller.editor.commands.setTextSelection(blank));
  expect(chat()).toEqual(['小林', '<到了吗', '>还有两站', '<好', '<了吗', '>还有', '<到了吗']);
});

it('别的文字粘贴到一条消息里：不管几段都在这一条里，段与段之间换行；粘贴到名字里连成一行；一条里的几个字粘贴到哪儿都只是字', async () => {
  const { r, screen, chat } = await chatEntry('小林', '<到了吗', '>还有两站');
  caretIn(r, '上面', 2);
  r.controller.editor.commands.splitBlock();
  typeText(r.controller, '第二段');
  selectFrom(r, '上面', 0, '第二段', 3);
  copyPaste(r, () => caretIn(r, '到了吗', 3));
  expect(chat()).toEqual(['小林', '<到了吗上面⏎第二段', '>还有两站']);
  selectFrom(r, '上面', 0, '第二段', 3);
  copyPaste(r, () => caretIn(r, '小林', 2));
  expect(chat()![0]).toBe('小林上面 第二段');
  select(r, '两站');
  copyPaste(r, () => caretIn(r, '第二段', 0));
  expect(screen()[1]).toBe('p:两站第二段');
  // 剪贴板上只有带编号的纯文字：也还是文字，不会换成一个编号列表把聊天记录断开
  const { schema } = r.controller.editor;
  const lines = ['1. 一', '2. 二'].map((text) => schema.nodes.paragraph!.create(null, schema.text(text)));
  caretIn(r, '还有两站', 2);
  paste(r, new Slice(Fragment.from(lines), 1, 1), { text: '1. 一\n2. 二' });
  expect(chat()).toEqual(['小林上面 第二段', '<到了吗上面⏎第二段', '>还有1. 一⏎2. 二两站']);
});

it('光标在一条消息里，粘贴整个物体：放在这段聊天记录后面，不会把它拆成两段', async () => {
  const { r, screen } = await chatEntry('小林', '<到了吗', '>还有两站');
  pickFigure(r, 1);
  copyPaste(r, () => caretIn(r, '到了吗', 1));
  const one = ['小林', '<到了吗', '>还有两站'];
  expect(screen()).toEqual(['p:上面', one, one, 'p:']);
});

// ---------------------------------------------------------------------------
// 同步、字数、空白草稿、只读
// ---------------------------------------------------------------------------

it('字数、纯文本：名字、每条消息、题注各是一行；界面数的和主进程存的一样；能查找替换', async () => {
  const { r, id, chat } = await chatEntry('小林', '<到了吗', '>two stops');
  const { pos, node } = blockAt(r, 1);
  r.controller.editor.commands.setTextSelection(pos + node.nodeSize - 2);
  typeText(r.controller, '约饭');
  await r.main.settle();
  const text = docToText(r.main.vault.getDoc(id));
  expect(text).toBe('上面\n小林\n到了吗\ntwo stops\n约饭\n');
  expect(r.main.vault.getMeta(id).words).toBe(11);
  expect((await snapshot(r)).words).toBe(countText(text).words);
  r.controller.find('到了', {});
  expect((await snapshot(r)).findCount).toBe(1);
  r.controller.replaceEvery('出发');
  expect(chat()).toEqual(['小林', '<出发吗', '>two stops', '#约饭']);
});

it('只放了一段空的聊天记录的新文章不是空白草稿：离开它也不会被清掉', async () => {
  const r = (rig = await bootRenderer());
  await r.actions.newArticle();
  const id = r.current();
  r.controller.insertChat(['them']);
  await r.actions.newArticle();
  await r.main.settle();
  expect(r.main.vault.hasArticle(id)).toBe(true);
  expect(outline(r.main.vault.getDoc(id))).toEqual([['', '<'], 'p:']);
});

it('回收站里的文章：插不进聊天记录，里面的消息也改不了', async () => {
  const { r, id, screen } = await chatEntry('小林', '<到了吗');
  await r.main.settle();
  await r.actions.trashArticle(id);
  await r.actions.setNav({ kind: 'trash' });
  await r.actions.selectArticle(id);
  const before = screen();
  r.controller.insertChat(['me']);
  caretIn(r, '到了吗', 3);
  for (const op of ['meBelow', 'switchSide', 'editTime', 'deleteChat'] as const) expect(r.controller.chatCommand(op)).toBe(false);
  expect(screen()).toEqual(before);
});
