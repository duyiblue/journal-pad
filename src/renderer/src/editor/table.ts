/**
 * 表格：物体的一种主体（物体共同的规则见 figure.ts）。格子里是普通的段落（不能再放图片、列表、表格）。
 *
 * 选格子、在格子间移动、增删行列、合并拆分用的是 prosemirror-tables（随 TipTap 装着的 @tiptap/pm/tables）。这里另外加上：
 *   - 列宽按比例记在表格上（widths，每一列占百分之几；null 是一样宽）。表格总是和正文一样宽（或者拖成的宽度），
 *     窗口多窄都不会出界；拖两列之间的线调宽窄：一列变宽，旁边那列就变窄，表格总宽不变；
 *   - 新加的行、列（以及拆分出来的格子）照着旁边的格子对齐：加行照上下的，加列照左右的；
 *   - 只有一种样子：细边框，标题行（第一行，默认有）加粗、浅底色。
 */

import { Extension, Node } from '@tiptap/core';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import { NodeSelection, Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import {
  addColumnAfter,
  addColumnBefore,
  addRowAfter,
  addRowBefore,
  deleteColumn,
  deleteRow,
  goToNextCell,
  isInTable,
  mergeCells,
  rowIsHeader,
  selectedRect,
  splitCell,
  TableMap,
  tableEditing,
  tableNodeTypes,
} from '@tiptap/pm/tables';
import type { EditorView, NodeView, ViewMutationRecord } from '@tiptap/pm/view';
import { t } from '../../../shared/i18n';
import { DEFAULT_ALIGN, isAlign, type Align } from '../../../shared/text';
import type { TableOp } from '../../../shared/types';
import { addResizeHandles, dispatchStep, figureAt, figureOf, onFigureControl } from './figure';

/** 拖列宽时，一列最窄多少像素（屏幕上）。 */
const MIN_COLUMN_PX = 24;

// ---------------------------------------------------------------------------
// 列宽
// ---------------------------------------------------------------------------

function validWidths(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0);
}

/** 表格上记着的列宽，换成每一列占的比例（加起来是 1）；没记、记的列数不对，就是一样宽。 */
export function columnFractions(widths: unknown, columns: number): number[] {
  if (!validWidths(widths) || widths.length !== columns) return Array.from({ length: columns }, () => 1 / columns);
  const sum = widths.reduce((a, b) => a + b, 0);
  return widths.map((w) => w / sum);
}

/** 比例换成记在文件里的样子：每一列占百分之几，保留一位小数。 */
function toPercents(fractions: readonly number[]): number[] {
  return fractions.map((f) => Math.max(0.1, Math.round(f * 1000) / 10));
}

// ---------------------------------------------------------------------------
// 新建
// ---------------------------------------------------------------------------

/** 一个 rows 行、cols 列的空表格，放在一个物体里（第一行是标题行）。 */
export function tableFigure(schema: Schema, rows: number, cols: number): PMNode {
  const { paragraph, tableRow, tableCell, tableHeader, table, figure, caption } = schema.nodes;
  const row = (header: boolean): PMNode =>
    tableRow!.create(
      null,
      Array.from({ length: cols }, () => (header ? tableHeader! : tableCell!).create(null, paragraph!.create({ textAlign: DEFAULT_ALIGN }))),
    );
  const body = table!.create(null, Array.from({ length: rows }, (_, i) => row(i === 0)));
  return figure!.create(null, [body, caption!.create()]);
}

// ---------------------------------------------------------------------------
// 操作
// ---------------------------------------------------------------------------

/** 光标在表格里时，表格菜单上哪几项能用。 */
export interface TableState {
  header: boolean;
  merge: boolean;
  split: boolean;
  deleteRow: boolean;
  deleteColumn: boolean;
}

export function tableState(state: EditorState): TableState | null {
  if (!isInTable(state)) return null;
  const rect = selectedRect(state);
  return {
    header: rowIsHeader(rect.map, rect.table, 0),
    merge: mergeCells(state),
    split: splitCell(state),
    deleteRow: !(rect.top === 0 && rect.bottom === rect.map.height),
    deleteColumn: !(rect.left === 0 && rect.right === rect.map.width),
  };
}

/** 标题行开关：管的总是第一行，不管光标在哪一行（prosemirror-tables 自带的那个管的是光标所在的行）。 */
function toggleFirstRowHeader(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  if (!isInTable(state)) return false;
  const { map, table, tableStart } = selectedRect(state);
  const types = tableNodeTypes(state.schema);
  const to = rowIsHeader(map, table, 0) ? types.cell : types.header_cell;
  const tr = state.tr;
  for (const pos of map.cellsInRect({ left: 0, top: 0, right: map.width, bottom: 1 })) tr.setNodeMarkup(tableStart + pos, to, table.nodeAt(pos)!.attrs);
  dispatch?.(tr);
  return true;
}

const COMMANDS = {
  rowAbove: addRowBefore,
  rowBelow: addRowAfter,
  columnLeft: addColumnBefore,
  columnRight: addColumnAfter,
  deleteRow,
  deleteColumn,
  merge: mergeCells,
  split: splitCell,
  headerRow: toggleFirstRowHeader,
} as const;

/** 对光标所在的表格做一种操作：返回要执行的那一步；做不了（不在表格里、删到只剩零行……）是 null。 */
export function tableTransaction(state: EditorState, op: TableOp): Transaction | null {
  if (!isInTable(state)) return null;
  if (op === 'deleteTable') {
    // 表格连同它所在的物体（题注）一起删掉
    const fig = figureAt(state.selection);
    return fig ? state.tr.setSelection(NodeSelection.create(state.doc, fig.pos)).deleteSelection().scrollIntoView() : null;
  }
  const status = tableState(state)!;
  if ((op === 'deleteRow' && !status.deleteRow) || (op === 'deleteColumn' && !status.deleteColumn)) return null;
  const before = selectedRect(state);
  let tr: Transaction | null = null;
  if (!COMMANDS[op](state, (t) => (tr = t)) || !tr) return null;
  const done: Transaction = tr;
  const tablePos = before.tableStart - 1;
  const widths: unknown = before.table.attrs.widths;
  if (validWidths(widths) && (op === 'columnLeft' || op === 'columnRight' || op === 'deleteColumn')) {
    const old = columnFractions(widths, before.map.width);
    let next: number[];
    if (op === 'columnLeft') next = [...old.slice(0, before.left), old[before.left]!, ...old.slice(before.left)];
    else if (op === 'columnRight') next = [...old.slice(0, before.right), old[before.right - 1]!, ...old.slice(before.right)];
    else next = old.filter((_, i) => i < before.left || i >= before.right);
    const sum = next.reduce((a, b) => a + b, 0);
    done.setNodeAttribute(tablePos, 'widths', toPercents(next.map((f) => f / sum)));
  }
  settleCells(done, tablePos, op === 'columnLeft' || op === 'columnRight' ? 'row' : 'column');
  return done.scrollIntoView();
}

/** 一个格子的对齐方式（看它的第一段）；还没定下来的（刚加出来的格子）是 null。 */
function cellAlign(cell: PMNode): Align | null {
  const value: unknown = cell.firstChild?.attrs.textAlign;
  return isAlign(value) ? value : null;
}

/**
 * 刚加出来的格子（段落还没定下对齐方式的）照着旁边的格子对齐。axis：先看哪个方向的邻居——
 * 加行时看同一列的上下（column），加列时看同一行的左右（row）；都没有定下来的，再看另一个方向；还是没有，用默认对齐。
 */
function settleCells(tr: Transaction, tablePos: number, axis: 'row' | 'column'): void {
  const table = tr.doc.nodeAt(tablePos);
  if (table?.type.name !== 'table') return;
  const map = TableMap.get(table);
  const seen = new Set<number>();
  for (let i = 0; i < map.map.length; i++) {
    const rel = map.map[i]!;
    if (seen.has(rel)) continue;
    seen.add(rel);
    const cell = table.nodeAt(rel)!;
    let settled = true;
    cell.forEach((p) => {
      if (!isAlign(p.attrs.textAlign)) settled = false;
    });
    if (settled) continue;
    const row = Math.floor(i / map.width);
    const col = i % map.width;
    const around: [number, number][] =
      axis === 'column'
        ? [[row - 1, col], [row + 1, col], [row, col - 1], [row, col + 1]]
        : [[row, col - 1], [row, col + 1], [row - 1, col], [row + 1, col]];
    let align: Align = DEFAULT_ALIGN;
    for (const [r, c] of around) {
      if (r < 0 || c < 0 || r >= map.height || c >= map.width) continue;
      const found = cellAlign(table.nodeAt(map.map[r * map.width + c]!)!);
      if (found) {
        align = found;
        break;
      }
    }
    cell.forEach((p, offset) => {
      if (!isAlign(p.attrs.textAlign)) tr.setNodeAttribute(tablePos + 1 + rel + 1 + offset, 'textAlign', align);
    });
  }
}

// ---------------------------------------------------------------------------
// 画在页面上
// ---------------------------------------------------------------------------

class TableView implements NodeView {
  readonly dom: HTMLElement;
  readonly contentDOM: HTMLElement;
  private readonly table: HTMLTableElement;
  private readonly colgroup: HTMLElement;
  private readonly stopResize: () => void;
  /** 鼠标挨着的那条列线（第几列右边的那条）；不挨着是 null。 */
  private hover: number | null = null;
  /** 正拖着列线：松手、或者视图销毁时调用。 */
  private dragging: (() => void) | null = null;

  constructor(
    private node: PMNode,
    private readonly view: EditorView,
    private readonly getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('div');
    this.dom.className = 'jp-table';
    const grip = document.createElement('span');
    grip.className = 'jp-grip';
    grip.contentEditable = 'false';
    grip.addEventListener('mouseenter', () => (grip.title = t().figure.selectTable));
    grip.addEventListener('mousedown', (e) => this.selectFigure(e));
    this.table = document.createElement('table');
    this.colgroup = document.createElement('colgroup');
    this.contentDOM = document.createElement('tbody');
    this.table.append(this.colgroup, this.contentDOM);
    this.dom.append(grip, this.table);
    this.stopResize = addResizeHandles(view, this.dom, () => this.figurePos());
    this.dom.addEventListener('mousemove', (e) => this.dragging === null && this.setHover(this.boundaryAt(e)));
    this.dom.addEventListener('mouseleave', () => this.dragging === null && this.setHover(null));
    this.dom.addEventListener('mousedown', (e) => this.startColumnDrag(e));
    this.renderColumns(columnFractions(node.attrs.widths, TableMap.get(node).width));
  }

  private figurePos(): number | null {
    const pos = this.getPos();
    return pos === undefined ? null : (figureOf(this.view.state.doc.resolve(pos))?.pos ?? null);
  }

  /** 左上角的小方块：点它选中整个表格（连同题注），就可以删除、复制、拖走、改对齐。 */
  private selectFigure(event: MouseEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const pos = this.figurePos();
    if (pos === null) return;
    this.view.focus();
    this.view.dispatch(this.view.state.tr.setSelection(NodeSelection.create(this.view.state.doc, pos)));
  }

  private renderColumns(fractions: readonly number[]): void {
    while (this.colgroup.children.length > fractions.length) this.colgroup.lastElementChild!.remove();
    while (this.colgroup.children.length < fractions.length) this.colgroup.appendChild(document.createElement('col'));
    fractions.forEach((f, i) => ((this.colgroup.children[i] as HTMLElement).style.width = `${(f * 100).toFixed(3)}%`));
  }

  /** 鼠标挨着哪条列线（左右各 4 像素以内）；只读的表格拖不动列线。 */
  private boundaryAt(event: MouseEvent): number | null {
    if (!this.view.editable || onFigureControl(event)) return null;
    const rect = this.table.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientY > rect.bottom) return null;
    const fractions = columnFractions(this.node.attrs.widths, TableMap.get(this.node).width);
    let x = rect.left;
    for (let i = 0; i < fractions.length - 1; i++) {
      x += fractions[i]! * rect.width;
      if (Math.abs(event.clientX - x) <= 4) return i;
    }
    return null;
  }

  private setHover(index: number | null): void {
    this.hover = index;
    this.dom.classList.toggle('col-resize', index !== null);
  }

  /** 拖一条列线：左边那列变宽，右边那列就变窄（总宽不变）。拖的过程中只改页面上的宽度，松手时才改文档（一步撤销）。 */
  private startColumnDrag(event: MouseEvent): void {
    if (event.button !== 0) return;
    const index = this.boundaryAt(event);
    if (index === null) return;
    event.preventDefault();
    const rect = this.table.getBoundingClientRect();
    const start = columnFractions(this.node.attrs.widths, TableMap.get(this.node).width);
    const pair = start[index]! + start[index + 1]!;
    const min = Math.min(pair / 2, MIN_COLUMN_PX / rect.width);
    let fractions = start;
    const move = (e: MouseEvent): void => {
      const left = Math.min(pair - min, Math.max(min, start[index]! + (e.clientX - event.clientX) / rect.width));
      fractions = [...start];
      fractions[index] = left;
      fractions[index + 1] = pair - left;
      this.renderColumns(fractions);
    };
    const finish = (apply: boolean): void => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      this.dragging = null;
      this.setHover(null);
      const pos = this.getPos();
      const widths = toPercents(fractions);
      if (!apply || pos === undefined || !this.view.editable || JSON.stringify(widths) === JSON.stringify(this.node.attrs.widths)) return;
      dispatchStep(this.view, this.view.state.tr.setNodeAttribute(pos, 'widths', widths));
    };
    const up = (): void => finish(true);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    this.dragging = () => finish(false);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    if (this.dragging === null) this.renderColumns(columnFractions(node.attrs.widths, TableMap.get(node).width));
    return true;
  }

  // 拖列线、点左上角的方块、拖角上的把手：这些不是在格子里选文字。
  stopEvent(event: Event): boolean {
    return onFigureControl(event) || this.dragging !== null || (event.type === 'mousedown' && this.hover !== null);
  }

  ignoreMutation(m: ViewMutationRecord): boolean {
    if (m.type === 'selection') return false;
    return !this.contentDOM.contains(m.target) || (m.type === 'attributes' && m.target === this.contentDOM);
  }

  destroy(): void {
    this.dragging?.();
    this.stopResize();
  }
}

// ---------------------------------------------------------------------------
// 节点
// ---------------------------------------------------------------------------

const cellAttributes = {
  colspan: {
    default: 1,
    validate: 'number',
    parseHTML: (el: HTMLElement) => Math.max(1, Number(el.getAttribute('colspan')) || 1),
    renderHTML: (attrs: Record<string, unknown>) => (Number(attrs.colspan) > 1 ? { colspan: attrs.colspan } : {}),
  },
  rowspan: {
    default: 1,
    validate: 'number',
    parseHTML: (el: HTMLElement) => Math.max(1, Number(el.getAttribute('rowspan')) || 1),
    renderHTML: (attrs: Record<string, unknown>) => (Number(attrs.rowspan) > 1 ? { rowspan: attrs.rowspan } : {}),
  },
};

/** 长短不对、写得不对的列宽：当作没记（一样宽）。 */
function parseWidths(value: string | undefined): number[] | null {
  const list = (value ?? '').split(',').map(Number);
  return validWidths(list) ? list : null;
}

/** 列宽的数量和表格的列数对不上了（粘贴、别的操作改了表格的形状）：改回一样宽。 */
function widthsPlugin(): Plugin {
  return new Plugin({
    key: new PluginKey('jpTableWidths'),
    appendTransaction(transactions, _old, state) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      let tr: Transaction | null = null;
      state.doc.forEach((fig, offset) => {
        const table = fig.type.name === 'figure' ? fig.firstChild : null;
        if (table?.type.name !== 'table' || !validWidths(table.attrs.widths)) return;
        if (table.attrs.widths.length !== TableMap.get(table).width) (tr ??= state.tr).setNodeAttribute(offset + 1, 'widths', null);
      });
      return tr;
    },
  });
}

export const Table = Node.create({
  name: 'table',
  group: 'figureBody',
  content: 'tableRow+',
  isolating: true,

  addAttributes() {
    return {
      widths: {
        default: null,
        validate: (value: unknown) => {
          if (value !== null && !validWidths(value)) throw new RangeError('table widths');
        },
        parseHTML: (el: HTMLElement) => parseWidths(el.dataset.widths),
        renderHTML: (attrs: Record<string, unknown>) => (validWidths(attrs.widths) ? { 'data-widths': attrs.widths.join(',') } : {}),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'table' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['table', HTMLAttributes, ['tbody', 0]];
  },

  addNodeView() {
    return ({ node, view, getPos }) => new TableView(node, view, getPos);
  },

  addKeyboardShortcuts() {
    return {
      // Tab 到下一格；在最后一格按 Tab，先在下面加一行。⇧Tab 回到上一格。
      Tab: () => {
        const view = this.editor.view;
        if (!isInTable(view.state)) return false;
        if (!view.editable || goToNextCell(1)(view.state, view.dispatch)) return true;
        const tr = tableTransaction(view.state, 'rowBelow');
        if (tr) {
          dispatchStep(view, tr);
          goToNextCell(1)(view.state, view.dispatch);
        }
        return true;
      },
      'Shift-Tab': () => {
        const view = this.editor.view;
        if (!isInTable(view.state)) return false;
        goToNextCell(-1)(view.state, view.dispatch);
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    return [tableEditing({ allowTableNodeSelection: false }), widthsPlugin()];
  },
});

export const TableRow = Node.create({
  name: 'tableRow',
  content: '(tableCell | tableHeader)*',
  parseHTML: () => [{ tag: 'tr' }],
  renderHTML: () => ['tr', 0],
});

export const TableCell = Node.create({
  name: 'tableCell',
  content: 'paragraph+',
  isolating: true,
  addAttributes: () => cellAttributes,
  parseHTML: () => [{ tag: 'td' }],
  renderHTML: ({ HTMLAttributes }) => ['td', HTMLAttributes, 0],
});

export const TableHeader = Node.create({
  name: 'tableHeader',
  content: 'paragraph+',
  isolating: true,
  addAttributes: () => cellAttributes,
  parseHTML: () => [{ tag: 'th' }],
  renderHTML: ({ HTMLAttributes }) => ['th', HTMLAttributes, 0],
});

/** prosemirror-tables 靠节点上的 tableRole 认出哪个节点是表格、行、格子。 */
const ROLES: Record<string, string> = { table: 'table', tableRow: 'row', tableCell: 'cell', tableHeader: 'header_cell' };

export const TableRoles = Extension.create({
  name: 'jpTableRoles',
  extendNodeSchema(extension) {
    const role = ROLES[extension.name];
    return role ? { tableRole: role } : {};
  },
});
