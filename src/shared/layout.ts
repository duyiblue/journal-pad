/**
 * 三栏布局的尺寸：左栏（侧边栏）｜中栏（文章列表）｜右栏（编辑区），栏与栏之间各有一条分隔线。
 *
 * 左栏、中栏各有一个“想要的宽度”（存在偏好里，由用户拖分隔线决定），右栏拿剩下的。
 * 这里只有数字；窗口放不下时谁先让，只写在样式表里（app.css 的 .workspace）。
 */

export type ColumnKey = 'sidebar' | 'list';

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
