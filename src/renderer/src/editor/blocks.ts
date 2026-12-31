/**
 * 选中了哪几段。格式刷（取谁的对齐、刷到哪几段，见 painter.ts）和对齐按钮（改哪几段，见 extensions.ts 的 setTextAlign）
 * 用的是同一个答案：屏幕上看着选中了哪几段，就是哪几段。
 */

import type { Node as PMNode } from '@tiptap/pm/model';
import type { Selection } from '@tiptap/pm/state';

/** 选中的一段。题注、一条消息也算一段。 */
export interface SelectedBlock {
  node: PMNode;
  pos: number;
  /** 整段都选中了。没选中的只剩手动换行（⇧回车）的也算：看得见的字都选上了。 */
  whole: boolean;
  /** 其中选中了哪些文字、引用、换行。 */
  inline: PMNode[];
}

/** 这一段里 from 到 to 之间没有字：什么都没有，或者只有手动换行。 */
function blank(block: PMNode, from: number, to: number): boolean {
  let found = false;
  if (from < to) block.nodesBetween(from, to, (child) => void (found ||= child.type.name !== 'hardBreak'));
  return !found;
}

/**
 * 选中了哪几段，按先后排。没有选区，就是光标所在的那一段。
 *
 * 一个字都没选中的那一段不算，哪怕选区的一头在它里面：按 ⇧↓ 选一行、拖到下一行的开头，选区就到了下一段的开头；
 * 从上一行的末尾拖起也一样。屏幕上看着选中的，只有中间那一段。空行没有字可选，选区越过了它就算。
 */
export function selectedBlocks({ $from, empty, ranges }: Selection): SelectedBlock[] {
  const blocks: SelectedBlock[] = [];
  for (const range of ranges) {
    const { pos: from } = range.$from;
    const { pos: to } = range.$to;
    $from.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      const { size } = node.content;
      const start = Math.max(from - pos - 1, 0);
      const end = Math.min(to - pos - 1, size);
      const inline: PMNode[] = [];
      node.nodesBetween(start, end, (child) => void inline.push(child));
      if (empty || inline.length || (size === 0 && to > pos + 1)) {
        blocks.push({ node, pos, whole: blank(node, 0, start) && blank(node, end, size), inline });
      }
      return false;
    });
  }
  return blocks.sort((a, b) => a.pos - b.pos); // 选中了表格里的几格时，ranges 里排在头一个的是拖到的那一格
}
