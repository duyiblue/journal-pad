import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { afterEach, expect, it } from 'vitest';
import { DEFAULT_ALIGN } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, typeText, type Rig } from './harness';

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
