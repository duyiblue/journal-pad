/** 应用菜单（中文）。大部分菜单项只是把命令转给当前窗口的界面去执行。 */

import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import type { Command } from '../../shared/api';
import { APP_NAME } from '../../shared/brand';
import type { AppConfig } from './config';
import { isAsking, pickOpenPath, pickSavePath } from './dialogs';
import { createWindow, requestCreate, requestOpen, sendEvent, showInfo, targetCtx } from './windows';

const isMac = process.platform === 'darwin';

function command(cmd: Command): () => void {
  return () => {
    const ctx = targetCtx();
    // 这个窗口正开着询问框等用户回答：不在它背后执行命令（见 dialogs.ts 的 isAsking）。
    if (ctx && !isAsking(ctx.win)) sendEvent(ctx, 'command', cmd);
  };
}

/** ⌘W / Ctrl+W：有文件开着就关文件（回到欢迎页）；已经在欢迎页了，就把窗口关掉。 */
function closeFileOrWindow(): void {
  const ctx = targetCtx();
  if (!ctx || isAsking(ctx.win)) return;
  if (ctx.session) sendEvent(ctx, 'command', 'closeFile');
  else ctx.win.close();
}

async function menuNewFile(): Promise<void> {
  const ctx = targetCtx();
  const path = await pickSavePath(ctx?.win, { title: `新建${APP_NAME}文件`, buttonLabel: '创建' });
  if (path) requestCreate(path, ctx);
}

async function menuOpenFile(): Promise<void> {
  const ctx = targetCtx();
  const path = await pickOpenPath(ctx?.win);
  if (path) requestOpen(path, ctx);
}

export function buildMenu(config: AppConfig): void {
  const recent = config.recent;
  const recentItems: MenuItemConstructorOptions[] = recent.length
    ? [
        ...recent.map((r) => ({
          label: r.path,
          click: () => requestOpen(r.path, targetCtx()),
        })),
        { type: 'separator' as const },
        {
          label: '清除列表',
          click: () => {
            config.clearRecent();
            buildMenu(config);
          },
        },
      ]
    : [{ label: '（空）', enabled: false }];

  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      label: APP_NAME,
      submenu: [
        { label: `关于${APP_NAME}`, click: () => showInfo('about') },
        { type: 'separator' },
        { label: `隐藏${APP_NAME}`, role: 'hide' },
        { label: '隐藏其他', role: 'hideOthers' },
        { label: '全部显示', role: 'unhide' },
        { type: 'separator' },
        { label: `退出${APP_NAME}`, role: 'quit' },
      ],
    });
  }

  template.push({
    label: '文件',
    submenu: [
      { label: '新建文件…', accelerator: 'CmdOrCtrl+Shift+N', click: () => void menuNewFile() },
      { label: '打开文件…', accelerator: 'CmdOrCtrl+O', click: () => void menuOpenFile() },
      { label: '最近打开', submenu: recentItems },
      { type: 'separator' },
      { label: '保存', accelerator: 'CmdOrCtrl+S', click: command('save') },
      { label: '另存为…', accelerator: 'CmdOrCtrl+Shift+S', click: command('saveAs') },
      { type: 'separator' },
      { label: '修改密码…', click: command('changePassword') },
      { label: '放弃未保存的修改…', click: command('revert') },
      { type: 'separator' },
      { label: '关闭文件', accelerator: 'CmdOrCtrl+W', click: closeFileOrWindow },
      ...(isMac ? [] : [{ type: 'separator' as const }, { label: '退出', role: 'quit' as const }]),
    ],
  });

  template.push({
    label: '编辑',
    submenu: [
      { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: command('undo') },
      { label: '重做', accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', click: command('redo') },
      { type: 'separator' },
      { label: '剪切', role: 'cut' },
      { label: '复制', role: 'copy' },
      { label: '粘贴', role: 'paste' },
      { label: '粘贴为纯文本', role: 'pasteAndMatchStyle' },
      { label: '全选', role: 'selectAll' },
      { type: 'separator' },
      { label: '在本文中查找…', accelerator: 'CmdOrCtrl+F', click: command('find') },
      { label: '搜索所有文章…', accelerator: 'CmdOrCtrl+Shift+F', click: command('searchAll') },
    ],
  });

  template.push({
    label: '文章',
    submenu: [
      { label: '新建文章', accelerator: 'CmdOrCtrl+N', click: command('newArticle') },
      { type: 'separator' },
      { label: '历史版本与修改记录…', click: command('showHistory') },
      { label: '移到回收站', click: command('trashArticle') },
      { type: 'separator' },
      { label: '管理类别与标签…', click: command('manage') },
    ],
  });

  template.push({
    label: '格式',
    submenu: [
      { label: '加粗', accelerator: 'CmdOrCtrl+B', click: command('bold') },
      { label: '斜体', accelerator: 'CmdOrCtrl+I', click: command('italic') },
      { label: '下划线', accelerator: 'CmdOrCtrl+U', click: command('underline') },
      { label: '删除线', accelerator: 'CmdOrCtrl+Shift+X', click: command('strike') },
      { type: 'separator' },
      { label: '项目符号列表', accelerator: 'CmdOrCtrl+Shift+8', click: command('bulletList') },
      { label: '编号列表', accelerator: 'CmdOrCtrl+Shift+7', click: command('orderedList') },
      { type: 'separator' },
      { label: '清除格式', accelerator: 'CmdOrCtrl+\\', click: command('clearFormat') },
    ],
  });

  template.push({
    label: '视图',
    submenu: [
      { label: '放大', accelerator: 'CmdOrCtrl+=', click: command('zoomIn') },
      { label: '缩小', accelerator: 'CmdOrCtrl+-', click: command('zoomOut') },
      { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: command('zoomReset') },
      { type: 'separator' },
      { label: '切换全屏', role: 'togglefullscreen' },
      ...(app.isPackaged
        ? []
        : [
            { type: 'separator' as const },
            { label: '开发者工具', role: 'toggleDevTools' as const },
            { label: '重新加载界面', role: 'reload' as const },
          ]),
    ],
  });

  template.push({
    label: '窗口',
    role: 'window',
    submenu: [
      { label: '新建窗口', click: () => void createWindow() },
      { type: 'separator' },
      { label: '最小化', role: 'minimize' },
      { label: '缩放', role: 'zoom' },
      ...(isMac ? [{ type: 'separator' as const }, { label: '前置全部窗口', role: 'front' as const }] : []),
    ],
  });

  template.push({
    label: '帮助',
    role: 'help',
    submenu: [
      { label: '使用说明', click: () => showInfo('help') },
      ...(isMac ? [] : [{ label: `关于${APP_NAME}`, click: () => showInfo('about') }]),
    ],
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
