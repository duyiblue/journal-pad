/**
 * 应用菜单（当前界面语言）。大部分菜单项只是把命令转给当前窗口的界面去执行。
 * 换语言时整个菜单重建一遍（见 applyLanguage）。
 */

import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import type { Command, ContextMenuSpec } from '../../shared/api';
import { getLang, LANGS, LANGUAGE_NAMES, languageMenuLabel, setLang, t, type Lang } from '../../shared/i18n';
import type { ChatOp, TableOp } from '../../shared/types';
import type { AppConfig } from './config';
import { isAsking, pickOpenPath, pickSavePath } from './dialogs';
import { allContexts, createWindow, focusedCtx, refresh, requestCreate, requestOpen, sendEvent, showInfo, targetCtx, type WindowCtx } from './windows';

const isMac = process.platform === 'darwin';

function command(cmd: Command): () => void {
  return () => {
    const ctx = targetCtx();
    // 这个窗口正开着询问框等用户回答：不在它背后执行命令（见 dialogs.ts 的 isAsking）。
    if (ctx && !isAsking(ctx.win)) sendEvent(ctx, 'command', cmd);
  };
}

/** 全选，交给界面去做（见界面的 selectAll）。最前面的不是我们的窗口，就是系统的对话框（打开、存储）：选的是它里面的，比如文件名。 */
function selectAll(): void {
  if (focusedCtx()) command('selectAll')();
  else if (isMac) Menu.sendActionToFirstResponder('selectAll:');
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
  const path = await pickSavePath(ctx?.win, { title: t().files.newTitle, buttonLabel: t().files.createButton });
  if (path) requestCreate(path, ctx);
}

/**
 * 选定（或改换）界面语言：记进本机配置，主进程自己换过去、重建菜单，再通知所有窗口。
 * 第一次选（在语言选择页上点的，或者直接从菜单里选的）也走这里；各个窗口收到通知后关掉语言选择页。
 */
export function applyLanguage(config: AppConfig, lang: Lang): void {
  config.setLanguage(lang);
  void config.flush(); // 立刻写下来：这是“每台电脑只问一次”的那个答案
  setLang(lang);
  buildMenu(config);
  for (const ctx of allContexts()) {
    refresh(ctx); // 窗口标题里的软件名
    sendEvent(ctx, 'language', lang);
  }
}

async function menuOpenFile(): Promise<void> {
  const ctx = targetCtx();
  const path = await pickOpenPath(ctx?.win);
  if (path) requestOpen(path, ctx);
}

export function buildMenu(config: AppConfig): void {
  const m = t().menu;
  const recent = config.recent;
  const recentItems: MenuItemConstructorOptions[] = recent.length
    ? [
        ...recent.map((r) => ({
          label: r.path,
          click: () => requestOpen(r.path, targetCtx()),
        })),
        { type: 'separator' as const },
        {
          label: m.clearRecent,
          click: () => {
            config.clearRecent();
            buildMenu(config);
          },
        },
      ]
    : [{ label: m.noRecent, enabled: false }];

  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push({
      label: t().app.name,
      submenu: [
        { label: m.about, click: () => showInfo('about') },
        { type: 'separator' },
        { label: m.hide, role: 'hide' },
        { label: m.hideOthers, role: 'hideOthers' },
        { label: m.showAll, role: 'unhide' },
        { type: 'separator' },
        { label: m.quit, role: 'quit' },
      ],
    });
  }

  template.push({
    label: m.file,
    submenu: [
      { label: m.newFile, accelerator: 'CmdOrCtrl+Shift+N', click: () => void menuNewFile() },
      { label: m.openFile, accelerator: 'CmdOrCtrl+O', click: () => void menuOpenFile() },
      { label: m.openRecent, submenu: recentItems },
      { type: 'separator' },
      { label: m.save, accelerator: 'CmdOrCtrl+S', click: command('save') },
      { label: m.saveAs, accelerator: 'CmdOrCtrl+Shift+S', click: command('saveAs') },
      { label: m.export, click: command('export') },
      { type: 'separator' },
      { label: m.changePassword, click: command('changePassword') },
      { label: m.revert, click: command('revert') },
      { type: 'separator' },
      { label: m.closeFile, accelerator: 'CmdOrCtrl+W', click: closeFileOrWindow },
      ...(isMac ? [] : [{ type: 'separator' as const }, { label: m.exit, role: 'quit' as const }]),
    ],
  });

  template.push({
    label: m.edit,
    submenu: [
      { label: m.undo, accelerator: 'CmdOrCtrl+Z', click: command('undo') },
      { label: m.redo, accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', click: command('redo') },
      { type: 'separator' },
      { label: m.cut, role: 'cut' },
      { label: m.copy, role: 'copy' },
      { label: m.paste, role: 'paste' },
      { label: m.selectAll, accelerator: 'CmdOrCtrl+A', click: selectAll },
      { type: 'separator' },
      // 引用另一篇文章（或其中选中的一段话）：在那一篇里“复制为引用”，回到正在写的这一篇“粘贴引用”。
      { label: m.copyCitation, accelerator: 'CmdOrCtrl+Shift+K', click: command('copyCitation') },
      { label: m.pasteCitation, accelerator: 'CmdOrCtrl+K', click: command('pasteCitation') },
      { type: 'separator' },
      { label: m.find, accelerator: 'CmdOrCtrl+F', click: command('find') },
      { label: m.searchAll, accelerator: 'CmdOrCtrl+Shift+F', click: command('searchAll') },
    ],
  });

  template.push({
    label: m.insert,
    submenu: [
      { label: m.insertImage, click: command('insertImage') },
      { label: m.insertTable, click: command('insertTable') },
      { label: m.insertChat, click: command('insertChat') },
      // 认图上的字要用 macOS 自带的文字识别（见 ocr.ts）
      ...(isMac ? [{ label: m.chatFromShot, click: command('chatFromShot') }] : []),
      { label: m.insertRule, click: command('insertRule') },
      { label: m.insertLink, click: command('insertLink') },
      { type: 'separator' },
      // 选中了一段话，批的就是这段话；没有选中，批整篇。快捷键和 Google Docs、Windows 版 Word 的批注一样
      { label: m.annotate, accelerator: 'CmdOrCtrl+Alt+M', click: command('annotate') },
    ],
  });

  template.push({
    label: m.article,
    submenu: [
      { label: m.newArticle, accelerator: 'CmdOrCtrl+N', click: command('newArticle') },
      // 点引用跳到原文之后，回到刚才那一处。
      { label: m.citeBack, accelerator: 'CmdOrCtrl+[', click: command('citeBack') },
      { type: 'separator' },
      { label: m.history, click: command('showHistory') },
      { label: m.stats, click: command('showStats') },
      { label: m.ranking, click: command('showRanking') },
      { label: m.trash, click: command('trashArticle') },
      { type: 'separator' },
      { label: m.manage, click: command('manage') },
    ],
  });

  template.push({
    label: m.format,
    submenu: [
      { label: m.bold, accelerator: 'CmdOrCtrl+B', click: command('bold') },
      { label: m.italic, accelerator: 'CmdOrCtrl+I', click: command('italic') },
      { label: m.underline, accelerator: 'CmdOrCtrl+U', click: command('underline') },
      { label: m.strike, accelerator: 'CmdOrCtrl+Shift+X', click: command('strike') },
      { type: 'separator' },
      { label: m.bulletList, accelerator: 'CmdOrCtrl+Shift+8', click: command('bulletList') },
      { label: m.orderedList, accelerator: 'CmdOrCtrl+Shift+7', click: command('orderedList') },
      { type: 'separator' },
      // 和工具栏上的格式刷取、刷的是同一份格式（macOS 上是 ⌥⌘C / ⌥⌘V，其他系统 Ctrl+Alt+C / Ctrl+Alt+V）。
      { label: m.copyFormat, accelerator: 'CmdOrCtrl+Alt+C', click: command('copyFormat') },
      { label: m.pasteFormat, accelerator: 'CmdOrCtrl+Alt+V', click: command('pasteFormat') },
      { label: m.clearFormat, accelerator: 'CmdOrCtrl+\\', click: command('clearFormat') },
    ],
  });

  template.push({
    label: m.view,
    submenu: [
      { label: m.zoomIn, accelerator: 'CmdOrCtrl+=', click: command('zoomIn') },
      { label: m.zoomOut, accelerator: 'CmdOrCtrl+-', click: command('zoomOut') },
      { label: m.actualSize, accelerator: 'CmdOrCtrl+0', click: command('zoomReset') },
      { type: 'separator' },
      { label: m.toggleNotes, click: command('toggleNotes') },
      { type: 'separator' },
      { label: m.fullScreen, role: 'togglefullscreen' },
      { type: 'separator' },
      {
        // 标签里带上其他语言的“语言”一词：万一选错了、看不懂眼前这种语言，也认得出这一项。
        label: languageMenuLabel(),
        submenu: LANGS.map((lang) => ({
          label: LANGUAGE_NAMES[lang],
          type: 'radio' as const,
          checked: lang === getLang(),
          click: () => applyLanguage(config, lang),
        })),
      },
      ...(app.isPackaged
        ? []
        : [
            { type: 'separator' as const },
            { label: m.devTools, role: 'toggleDevTools' as const },
            { label: m.reload, role: 'reload' as const },
          ]),
    ],
  });

  template.push({
    label: m.window,
    role: 'window',
    submenu: [
      { label: m.newWindow, click: () => void createWindow() },
      { type: 'separator' },
      { label: m.minimize, role: 'minimize' },
      { label: m.zoom, role: 'zoom' },
      ...(isMac ? [{ type: 'separator' as const }, { label: m.front, role: 'front' as const }] : []),
    ],
  });

  template.push({
    label: m.help,
    role: 'help',
    submenu: [
      { label: m.guide, click: () => showInfo('help') },
      ...(isMac ? [] : [{ label: m.about, click: () => showInfo('about') }]),
    ],
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/**
 * 正文里的右键菜单。弹出哪些项由界面看着右键点在哪儿定（spec）；点了之后，和菜单栏上的命令一样发回给界面执行。
 * 测试模式下不真的弹出（自动化测试点不了原生菜单），只把菜单上有哪些项记下来。
 */
export function popupEditorMenu(ctx: WindowCtx, spec: ContextMenuSpec): void {
  const m = t().menu;
  const f = t().figure;
  const send = (cmd: Command) => () => {
    if (!isAsking(ctx.win)) sendEvent(ctx, 'command', cmd);
  };
  const items: (MenuItemConstructorOptions & { command?: Command })[] = [
    { label: m.cut, role: 'cut', enabled: spec.cut },
    { label: m.copy, role: 'copy', enabled: spec.copy },
    { label: m.paste, role: 'paste', enabled: spec.paste },
    { type: 'separator' },
  ];
  const add = (label: string, cmd: Command, extra: MenuItemConstructorOptions = {}): void => {
    items.push({ label, click: send(cmd), command: cmd, ...extra });
  };
  add(m.selectAll, 'selectAll');
  const { link } = spec;
  const l = t().link.ops;
  if (link.one || link.remove) items.push({ type: 'separator' });
  if (link.one) {
    add(l.open, 'openLink');
    add(l.copy, 'copyLink');
    if (link.remove) add(l.edit, 'editLink');
  }
  if (link.remove) add(l.remove, 'removeLink');
  if (spec.note || link.insert) items.push({ type: 'separator' });
  if (spec.note) add(t().note.annotate[spec.note], 'annotate');
  if (link.insert) add(l.insert, 'insertLink');
  if (spec.image) {
    items.push({ type: 'separator' });
    add(f.saveImage, 'saveImage');
  }
  const table = spec.table;
  if (table) {
    const op = (name: TableOp, enabled = true): void => add(f.tableOps[name], `table:${name}`, { enabled });
    items.push({ type: 'separator' });
    op('rowAbove');
    op('rowBelow');
    op('columnLeft');
    op('columnRight');
    items.push({ type: 'separator' });
    op('deleteRow', table.deleteRow);
    op('deleteColumn', table.deleteColumn);
    items.push({ type: 'separator' });
    op('merge', table.merge);
    op('split', table.split);
    add(f.tableOps.headerRow, 'table:headerRow', { type: 'checkbox', checked: table.header });
    items.push({ type: 'separator' });
    op('deleteTable');
  }
  const chat = spec.chat;
  if (chat) {
    const op = (name: ChatOp, enabled = true): void => add(t().chat.ops[name], `chat:${name}`, { enabled });
    items.push({ type: 'separator' });
    op('themAbove', chat.message);
    op('meAbove', chat.message);
    op('themBelow');
    op('meBelow');
    items.push({ type: 'separator' });
    op('switchSide', chat.message);
    op('editTime', chat.message);
    op('deleteMessage', chat.deletable);
    items.push({ type: 'separator' });
    op('deleteChat');
  }
  const hooks = globalThis.__journalPadTest;
  if (hooks) {
    hooks.menus.push(
      items.filter((i) => i.label).map((i) => ({ label: i.label!, enabled: i.enabled !== false, checked: i.checked, command: i.command })),
    );
    return;
  }
  if (!ctx.win.isDestroyed()) Menu.buildFromTemplate(items).popup({ window: ctx.win });
}
