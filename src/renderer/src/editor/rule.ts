/**
 * 横线：把上下的段落分开的一条线。
 *
 * 它自己就是一块，里面什么都没有，样子也没有可调的。和物体（figure.ts）一样独占一行，只能放在正文的最外层。
 *   - 放一条：在空行上打三个减号（多几个也行）再按回车；或者点工具栏上的按钮，放在光标处，和放图片是一个规矩（insertFigures）。
 *   - 去掉它：在它下面一行的开头按退格；或者点一下选中它，再删除。选中了也能剪切、复制，按住它就能拖走，和图片一样。
 *   - 它下面总有一行（extensions.ts 里的 trailingNode）：在文末放一条，还有地方接着写。
 * 它不是字：不计字数，搜不到，引用、批注记下的原文里也没有它。
 */

import { Node } from '@tiptap/core';
import { isHistoryTransaction } from '@tiptap/pm/history';
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { dispatchStep } from './figure';

export const HorizontalRule = Node.create({
  name: 'horizontalRule',
  draggable: true,
  parseHTML: () => [{ tag: 'hr' }],
  renderHTML: () => ['hr'],
  renderText: () => '---',

  addKeyboardShortcuts() {
    return {
      // 打的减号换成横线，光标留在它下面的空行上。独立成一步撤销：撤销一次，减号还在。
      Enter: () => {
        const { view } = this.editor;
        const { selection, tr } = view.state;
        const { $from, empty } = selection;
        const { parent, parentOffset, depth } = $from;
        const line = parent.textBetween(0, parent.content.size, '', ' ');
        if (!empty || depth !== 1 || parentOffset < parent.content.size || !/^-{3,}$/.test(line)) return false;
        dispatchStep(view, tr.delete($from.start(), $from.end()).insert($from.before(), this.type.create()).ensureMarks($from.marks()).scrollIntoView());
        return true;
      },
      // 下面一行有字的，编辑器自己就会删掉横线。是空行的，它删掉的却是空行，横线只是选中了，要再按一次：这里也一次就删掉。
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.depth !== 1 || $from.parent.content.size) return false;
        const at = $from.before();
        return $from.doc.resolve(at).nodeBefore?.type === this.type && this.editor.commands.deleteRange({ from: at - 1, to: at });
      },
    };
  },

  addProseMirrorPlugins() {
    const { type } = this;
    return [
      new Plugin({
        key: new PluginKey('jpRule'),
        // 它旁边的一整个列表选中删掉了，编辑器把光标放到就近的东西上：那就选中了横线，接着打的字会把它换掉。挪到它下面去，下面没有字就补一行
        appendTransaction(transactions, old, { doc, selection, tr, schema }) {
          if (!(selection instanceof NodeSelection) || selection.node.type !== type || !(old.selection instanceof TextSelection) || old.selection.empty) return null;
          if (!transactions.some((t) => t.docChanged && !isHistoryTransaction(t))) return null;
          const { to } = selection;
          const below = Selection.findFrom(doc.resolve(to), 1, true);
          return below ? tr.setSelection(below) : tr.insert(to, schema.nodes.paragraph!.create()).setSelection(TextSelection.create(tr.doc, to + 1));
        },
      }),
    ];
  },
});
