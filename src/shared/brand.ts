/**
 * 软件的名字和文件扩展名。主进程和界面都从这里取，不要在代码里另写一份。
 *
 * 中文名“日本”取自“日记本”；英文名 Journal Pad；扩展名 .jp 和两者都对得上。
 * 写不进代码的几处（package.json、electron-builder.yml、src/renderer/index.html）由
 * tests/unit/naming.test.ts 核对它们和这里一致。
 */

/** 中文名：窗口标题、菜单、对话框里显示的就是它，也是应用数据目录的名字。 */
export const APP_NAME = '日本';

/** 英文名。 */
export const APP_NAME_EN = 'Journal Pad';

/** 文件扩展名（不带点）。 */
export const FILE_EXTENSION = 'jp';
