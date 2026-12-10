/**
 * 三栏布局的尺寸规则：左栏（侧边栏）｜中栏（文章列表）｜右栏（编辑区），栏与栏之间各有一条分隔线。
 *
 * 左栏、中栏各有一个“想要的宽度”（存在偏好里，由用户拖分隔线决定），右栏拿剩下的。
 * 真正显示出来的宽度还要过一道“窗口放得下”：三栏谁也不能窄过自己的最小宽度；
 * 地方不够时先收右栏，右栏到了最小宽度再收中栏，中栏也到了最小宽度才收左栏。
 * 所以两条分隔线永远一左一右、都在窗口里，哪一栏都不会被挤没——不管偏好里存的是什么、窗口被拉成多窄。
 *
 * 页面是由样式表按这套规则排出来的（app.css 的 .workspace，各个最小宽度由 Workspace 从这里传给它）；
 * 这里的函数供拖动分隔线时计算用，也是测试核对页面的依据。两边必须一致。
 */

export type ColumnKey = 'sidebar' | 'list';

/** 左栏、中栏的宽度（像素）。 */
export interface ColumnWidths {
  sidebar: number;
  list: number;
}

/** 左栏、中栏“想要的宽度”能取的范围。 */
export const COLUMN_LIMITS: Record<ColumnKey, { min: number; max: number }> = {
  sidebar: { min: 150, max: 420 },
  list: { min: 200, max: 600 },
};

/**
 * 右栏（编辑区）最窄也要这么宽：正好是最小的窗口里、左栏中栏都取默认宽度时右栏的宽度。
 * 工具栏、标题下方那一排控件是照着这个宽度排的；再窄，日期那一格就会被挤成两行。
 */
export const EDITOR_MIN_WIDTH = 388;

/** 一条分隔线的宽度。 */
export const SPLITTER_WIDTH = 1;

/** 窗口的最小宽度。必须放得下三栏各自的最小宽度，也放得下默认的栏宽（tests/unit/layout.test.ts 核对）。 */
export const WINDOW_MIN_WIDTH = 900;

/** 左栏加中栏一共能占多宽：总宽度去掉两条分隔线，再给右栏留出它的最小宽度。 */
function roomForColumns(total: number): number {
  return total - 2 * SPLITTER_WIDTH - EDITOR_MIN_WIDTH;
}

/**
 * 真正显示出来的宽度。wanted：想要的宽度；total：整个工作区的宽度。
 * 和 app.css 里 .workspace 的 --sidebar-shown、--list-shown 是同一个算法。
 */
export function shownColumns(wanted: ColumnWidths, total: number): ColumnWidths {
  const room = roomForColumns(total);
  const sidebar = Math.max(COLUMN_LIMITS.sidebar.min, Math.min(wanted.sidebar, room - COLUMN_LIMITS.list.min));
  const list = Math.max(COLUMN_LIMITS.list.min, Math.min(wanted.list, room - sidebar));
  return { sidebar, list };
}

/**
 * 拖一条分隔线：它左边那一栏（column）想变成 width 这么宽。返回新的“想要的宽度”（只有这一栏变）。
 *
 * 这一栏最窄到自己的最小宽度；最宽到自己的最大宽度，并且要给它右边的各栏留出最小宽度——
 * 拖左边那条线时，右栏先让，右栏到了最窄中栏再让（中栏“想要的宽度”不变，地方腾出来它会自己宽回去）。
 * 超出范围的部分不算数：线停在它能到的最远处。得到的宽度总能原样显示出来，所以松手后存下的就是看到的。
 */
export function dragColumn(column: ColumnKey, wanted: ColumnWidths, total: number, width: number): ColumnWidths {
  const { min, max } = COLUMN_LIMITS[column];
  const room = roomForColumns(total);
  const most = column === 'sidebar' ? room - COLUMN_LIMITS.list.min : room - shownColumns(wanted, total).sidebar;
  const next = Math.max(min, Math.min(max, Math.floor(most), Math.round(width)));
  return { ...wanted, [column]: next };
}
