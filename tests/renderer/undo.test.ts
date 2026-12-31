/**
 * 撤销、重做的随机测试：不管怎么改，撤销一步就和改之前一模一样，重做一步就和撤销之前一模一样。
 *
 * 打字（有时是全选了用输入法打）、按键、改格式、格式刷、链接、开关列表、放物体和横线、剪贴（有时再改成带格式、改回来）、撤销、重做按随机的顺序来，每一步都核对；
 * 最后一路撤销到底，再一路重做回来。
 * 四次里有一次先选中全部文字：TipTap 对这样的选区另有一套处理（见 extensions.ts 的 ClearOnDelete）。
 *
 * 环境变量：UNDO_SEEDS（跑多少个种子，默认 100）、UNDO_ONLY（只跑这一个种子）。
 */

import { isHistoryTransaction, redoDepth, undoDepth } from '@tiptap/pm/history';
import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { TextSelection } from '@tiptap/pm/state';
import { afterEach, expect, it } from 'vitest';
import type { ChatOp, TableOp } from '../../src/shared/types';
import { bootRenderer, levels, mulberry32, paste, pasteRich, press, selectAllText, startComposing, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const STEPS = 60;
const seeds = process.env.UNDO_ONLY ? [Number(process.env.UNDO_ONLY)] : Array.from({ length: Number(process.env.UNDO_SEEDS ?? 100) }, (_, i) => i + 1);

const TABLE_OPS: TableOp[] = ['rowAbove', 'rowBelow', 'columnLeft', 'columnRight', 'deleteRow', 'deleteColumn', 'headerRow', 'deleteTable', 'merge', 'split'];
const CHAT_OPS: ChatOp[] = ['themAbove', 'meAbove', 'themBelow', 'meBelow', 'switchSide', 'deleteMessage', 'deleteChat'];

it('随便怎么改：每一步都能撤销、重做，回到的和当时一模一样', async () => {
  const r = (rig = await bootRenderer());
  const { controller } = r;
  const { editor } = controller;
  const { id: image } = await r.main.session.addImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const list = new Slice(Fragment.fromJSON(editor.schema, [levels('•一级 ••二级 •••三级 ••又二级 •又一级')]), 0, 0);

  /** 撤销、重做一步步能回到的样子，最近的在最后。盯着撤销历史记，因为一个操作偶尔占两步（TipTap 的退格）。 */
  let past: PMNode[] = [];
  let future: PMNode[] = [];
  editor.on('transaction', ({ transaction }) => {
    if (isHistoryTransaction(transaction) || undoDepth(editor.state) <= past.length) return;
    past.push(transaction.before);
    future = [];
  });

  for (const seed of seeds) {
    await r.actions.newArticle();
    past = [];
    future = [];
    const rnd = mulberry32(seed);
    const int = (n: number): number => Math.floor(rnd() * n);
    const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
    let clip = editor.state.selection.content();
    /** 随便选中一段，或者放个光标。 */
    const selectSome = (): void => {
      const { doc, tr } = editor.state;
      const ends = [int(doc.content.size + 1), int(doc.content.size + 1)].sort((a, b) => a - b);
      editor.view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(ends[0]!), doc.resolve(ends[rnd() < 0.5 ? 0 : 1]!))));
    };
    const edits: Record<string, () => unknown> = {
      打字: () => typeText(controller, pick(['海边', '嗯。', 'x'])),
      全选了组字: () => {
        editor.commands.selectAll();
        startComposing(r);
        typeText(controller, '海边');
      },
      回车: () => press(r, 'Enter'),
      退格: () => press(r, 'Backspace'),
      删除: () => press(r, 'Delete'),
      Tab: () => press(r, 'Tab', rnd() < 0.3),
      列表: () => controller.toggle(pick(['bulletList', 'orderedList'])),
      多级列表: () => pasteRich(r, list),
      加粗: () => controller.toggle('bold'),
      颜色: () => controller.setColor(pick(['textColor', 'highlight']), pick(['red', 'blue', null])),
      对齐: () => controller.setAlign(pick(['left', 'center'])),
      清除格式: () => controller.clearFormat(),
      格式刷: () => {
        controller.copyFormat();
        selectSome();
        controller.pasteFormat();
      },
      写链接: () => controller.startLink(false) && controller.finishLink(pick(['https://a.example', 'https://b.example']), pick([null, '海边', '链接'])),
      去掉链接: () => {
        controller.linkMenu(null);
        controller.removeLink();
      },
      表格: () => controller.insertTable(1 + int(2), 1 + int(2)),
      聊天记录: () => controller.insertChat(['them', 'me']),
      横线: () => controller.insertRule(),
      打减号: () => {
        typeText(controller, '---');
        press(r, 'Enter');
      },
      图片: () => controller.finishInsert(controller.beginInsert()!, [{ id: image, width: 1, height: 1 }]),
      改物体: () => controller.tableCommand(pick(TABLE_OPS)) || controller.chatCommand(pick(CHAT_OPS)),
      标时间: () => r.stamp(pick([null, '2026-12-05T18:03:00']), pick([null, '2026-12-05T18:30:00', '2026-12-05T21:00:00'])),
      复制: () => (clip = editor.state.selection.content()),
      粘贴: () => {
        paste(r, clip);
        for (let i = int(3); i > 0; i--) controller.setPasteStyle(i % 2 ? 'rich' : 'plain');
      },
    };

    const trace = [`种子 ${seed}`];
    /** 做一步，再核对：正文合法，撤销历史和记着的对得上。want：做完正文该是什么样；没有给的，变了就得占着撤销的一步。 */
    const step = (name: string, run: () => unknown, want?: PMNode): void => {
      const { doc, selection } = editor.state;
      const steps = past.length;
      trace.push(`${name}[${selection.from}-${selection.to}]`);
      run();
      const where = trace.slice(-12).join(' → ');
      const now = editor.state.doc;
      expect(now.toJSON(), where).toEqual((want ?? (past.length > steps ? now : doc)).toJSON());
      expect(() => now.check(), where).not.toThrow();
      expect([undoDepth(editor.state), redoDepth(editor.state)], where).toEqual([past.length, future.length]);
      controller.closeUndoGroup();
    };
    const undo = (): void => {
      const { doc } = editor.state;
      const want = past.pop();
      if (want) future.push(doc);
      step('撤销', () => controller.undo(), want ?? doc);
    };
    const redo = (): void => {
      const { doc } = editor.state;
      const want = future.pop();
      if (want) past.push(doc);
      step('重做', () => controller.redo(), want ?? doc);
    };

    for (let i = 0; i < STEPS; i++) {
      if (rnd() < 0.25) selectAllText(r);
      else selectSome();
      const dice = rnd();
      if (dice < 0.2) undo();
      else if (dice < 0.28) redo();
      else {
        const name = pick(Object.keys(edits));
        step(name, edits[name]!);
      }
    }
    while (past.length) undo();
    while (future.length) redo();
  }
}, 60_000 + seeds.length * 100);
